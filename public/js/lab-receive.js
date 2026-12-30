// WR Link — หน้าจัดการรับผล Lab (held_results lookup visit + held_result_items result editor)
// Workflow: อ่านผล -> แก้ไขผลได้ -> กด Report (อัปเดต released_by = ผู้รายงาน) -> กด Approve (อัปเดต approved_by = ผู้อนุมัติ)
(() => {
  function readSession() {
    try {
      return JSON.parse(localStorage.getItem('bloodgas_qc_session') || 'null');
    } catch {
      return null;
    }
  }

  const session = readSession();
  if (!session || !session.token) return;

  const canWrite = Boolean(session.user?.role && session.user.role !== 'viewer');
  const $ = (sel) => document.querySelector(sel);

  let initialized = false;
  let visitTable = null;
  let itemsTable = null;
  let visitsCache = [];
  let selectedHeldId = null;
  let currentDetail = null;
  let dirtyItems = new Map(); // item_id -> { item_id, result_value, flag, comment }
  let notesDirty = false;
  let busy = false;
  let navDebounceTimer = null;

  function getZoomScale() {
    return 1;
  }

  function calcVisitTableHeight() {
    const host = $('#labVisitTable');
    const zoom = getZoomScale();
    const viewH = window.innerHeight / zoom;
    if (host) {
      const rect = host.getBoundingClientRect();
      if (rect.top > 0) {
        // เต็มความสูงที่เหลือของหน้าจอ (เผื่อขอบการ์ดล่าง + footer)
        const footerH = document.querySelector('.app-footer')?.offsetHeight || 42;
        const avail = Math.floor(viewH - (rect.top / zoom) - footerH - 26);
        if (avail >= 260) return avail;
      }
    }
    return Math.max(420, Math.floor(viewH - 270));
  }

  function calcItemsTableHeight() {
    const host = $('#labItemsTable');
    const zoom = getZoomScale();
    const viewH = window.innerHeight / zoom;
    if (host) {
      const rect = host.getBoundingClientRect();
      if (rect.top > 0) {
        const footerH = document.querySelector('.app-footer')?.offsetHeight || 42;
        const avail = Math.floor(viewH - (rect.top / zoom) - footerH - 96);
        if (avail >= 240) return avail;
      }
    }
    return Math.max(380, Math.floor(viewH - 360));
  }

  const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

  const notify = (msg, isError = false) => {
    if (window.AppUI?.toast) window.AppUI.toast(msg, isError);
    else if (isError) alert(msg);
  };

  async function apiFetch(url, { method = 'GET', body } = {}) {
    const res = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${session.token}`
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await res.json().catch(() => null);
    if (res.status === 401) {
      try { localStorage.removeItem('bloodgas_qc_session'); } catch {}
      window.location.href = '/login.html';
      throw new Error('session หมดอายุ');
    }
    if (!res.ok || !json || json.status === 'error') {
      throw new Error(json?.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    }
    return json;
  }

  function toLocalIsoDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(String(val).replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString('th-TH', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
  }

  function formatShortDate(val) {
    if (!val) return '';
    const d = new Date(String(val).replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return String(val).slice(0, 10);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yy = String((d.getFullYear() + 543) % 100).padStart(2, '0');
    return `${dd}/${mm}/${yy}`;
  }

  function formatPreCell(val, at, idx) {
    if (!val) return '<span class="text-muted">—</span>';
    const shortDate = formatShortDate(at);
    const tip = at ? `ผลย้อนหลังครั้งที่ ${idx} (${formatDateTime(at)})` : `ผลย้อนหลังครั้งที่ ${idx}`;
    return `<div class="lab-pre-cell" title="${escapeHtml(tip)}">
      <span class="lab-pre-val">${escapeHtml(val)}</span>
      ${shortDate ? `<span class="lab-pre-date">${escapeHtml(shortDate)}</span>` : ''}
    </div>`;
  }

  function formatBirthdateAge(val) {
    if (!val) return '—';
    const d = new Date(String(val).slice(0, 10) + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return String(val);
    const today = new Date();
    let age = today.getFullYear() - d.getFullYear();
    const mDiff = today.getMonth() - d.getMonth();
    if (mDiff < 0 || (mDiff === 0 && today.getDate() < d.getDate())) age -= 1;
    const dateStr = d.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' });
    return `${dateStr} (${age >= 0 ? age : 0} ปี)`;
  }

  function bloodGasBarHtml(d) {
    const total = Number(d.total_items || 0);
    const approved = Number(d.approved_items || 0);
    const reportedTotal = Number(d.reported_items || 0);
    const reportedOnly = Math.max(0, reportedTotal - approved);
    const pending = Math.max(0, total - reportedTotal);

    const apvPct = total > 0 ? (approved / total) * 100 : 0;
    const repPct = total > 0 ? (reportedOnly / total) * 100 : 0;
    const penPct = Math.max(0, 100 - apvPct - repPct);

    const tip = `Blood Gas (${total} items) · Approve: ${approved} (${Math.round(apvPct)}%) · Report: ${reportedOnly} (${Math.round(repPct)}%) · ยังไม่เสร็จ: ${pending} (${Math.round(penPct)}%)`;
    return `<div class="lab-bg-bar" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
      <div class="lab-bg-seg lab-bg-approved" style="width:${apvPct.toFixed(1)}%"></div>
      <div class="lab-bg-seg lab-bg-reported" style="width:${repPct.toFixed(1)}%"></div>
      <div class="lab-bg-seg lab-bg-pending" style="width:${penPct.toFixed(1)}%"></div>
      <div class="lab-bg-ticks" aria-hidden="true"><span></span><span></span><span></span></div>
    </div>`;
  }

  function workflowSquareHtml(status) {
    const map = {
      pending: ['pending', 'รอรายงาน'],
      reported: ['reported', 'รายงานแล้ว (Report)'],
      approved: ['approved', 'อนุมัติแล้ว (Approve)'],
      rejected: ['rejected', 'ปฏิเสธ']
    };
    const [cls, label] = map[status] || ['pending', status || 'รอรายงาน'];
    return `<span class="lab-status-square ${cls}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
  }

  function workflowBadgeHtml(status) {
    const map = {
      pending: ['pending', 'รอรายงาน'],
      reported: ['reported', 'รายงานแล้ว'],
      approved: ['approved', 'อนุมัติแล้ว'],
      rejected: ['rejected', 'ปฏิเสธ']
    };
    const [cls, label] = map[status] || ['pending', status || 'รอรายงาน'];
    return `<span class="lab-status-pill ${cls}">${label}</span>`;
  }

  function itemStatusSquareHtml(status) {
    const map = {
      none: ['pending', 'รอรายงาน'],
      released: ['reported', 'รายงานแล้ว (Report)'],
      approved: ['approved', 'อนุมัติแล้ว (Approve)']
    };
    const [cls, label] = map[status] || ['pending', status || 'รอรายงาน'];
    return `<span class="lab-status-square ${cls}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
  }

  function itemStatusBadgeHtml(status) {
    const map = {
      none: ['none', 'รอรายงาน'],
      released: ['released', 'รายงานแล้ว'],
      approved: ['approved', 'อนุมัติแล้ว']
    };
    const [cls, label] = map[status] || ['none', status || 'รอรายงาน'];
    return `<span class="lab-status-pill ${cls}">${label}</span>`;
  }

  function updateSummaryStats(visits) {
    const list = Array.isArray(visits) ? visits : [];
    const total = list.length;
    const pending = list.filter((r) => r.workflow_status === 'pending').length;
    const reported = list.filter((r) => r.workflow_status === 'reported').length;
    const approved = list.filter((r) => r.workflow_status === 'approved').length;

    const set = (id, val) => { const el = $(id); if (el) el.textContent = String(val); };
    set('#labStatTotal', total);
    set('#labStatPending', pending);
    set('#labStatReported', reported);
    set('#labStatApproved', approved);
    set('#labVisitCount', total);
  }

  function updateDirtyUI() {
    const hasDirty = dirtyItems.size > 0 || notesDirty;
    const badge = $('#labDirtyBadge');
    const reportBtn = $('#labReportBtn');
    if (badge) badge.classList.toggle('hidden', !hasDirty);
    if (reportBtn) reportBtn.classList.toggle('lab-save-pulse', hasDirty);
    updateActionButtons();
  }

  function updateActionButtons() {
    const visit = currentDetail?.visit;
    const items = currentDetail?.items || [];
    const saveBtn = $('#labSaveBtn');
    const reportBtn = $('#labReportBtn');
    const approveBtn = $('#labApproveBtn');
    const unapproveBtn = $('#labUnapproveBtn');
    const resetBtn = $('#labResetBtn');
    const printBtn = $('#labPrintBtn');

    const isApproved = Boolean(visit && (visit.workflow_status === 'approved' || visit.status === 'approved'));
    if (printBtn) {
      printBtn.disabled = busy || !isApproved;
      printBtn.title = isApproved
        ? 'พิมพ์ใบรายงานผลตรวจ (F6)'
        : 'ต้องกด Approve ผลตรวจให้เรียบร้อยก่อนจึงจะพิมพ์ได้';
    }

    if (!visit || !canWrite) {
      [saveBtn, reportBtn, approveBtn, unapproveBtn, resetBtn].forEach((btn) => { if (btn) btn.disabled = true; });
      return;
    }

    const hasDirty = dirtyItems.size > 0 || notesDirty;
    const hasNonApproved = items.some((i) => i.action_status !== 'approved');
    const hasReleased = items.some((i) => i.action_status === 'released');
    const hasApproved = items.some((i) => i.action_status === 'approved');
    const hasEdited = items.some((i) => i.edit === 'Y');
    const isReported = Boolean(visit.released_by && String(visit.released_by).trim());

    if (saveBtn) saveBtn.disabled = busy || !hasDirty;
    if (reportBtn) reportBtn.disabled = busy || (!hasNonApproved && !hasDirty);
    if (resetBtn) resetBtn.disabled = busy || hasApproved || (!hasDirty && !hasEdited && !isReported);

    // ต้องกด Report ก่อน (และไม่มีค่าที่แก้ไขค้างยังไม่ Report) จึงจะกด Approve ได้
    const canApprove = !busy && isReported && hasReleased && !hasDirty;
    if (approveBtn) {
      approveBtn.disabled = !canApprove;
      if (!isReported) {
        approveBtn.title = 'ต้องกดปุ่ม Report เพื่อรายงานผลก่อนจึงจะ Approve ได้';
      } else if (hasDirty) {
        approveBtn.title = 'มีการแก้ไขผลตรวจ กรุณากด Report อีกครั้งก่อน Approve';
      } else if (!hasReleased) {
        approveBtn.title = 'ไม่มีรายการที่รอ Approve';
      } else {
        approveBtn.title = 'บันทึกผู้ตรวจสอบ (Approve By) วันที่ เวลา และส่งผลเข้า HIS (lbbk + labresult)';
      }
    }

    if (unapproveBtn) unapproveBtn.disabled = busy || !hasApproved;
  }

  function renderPatientInfo(visit) {
    const container = $('#labPtInfo');
    if (!container) return;

    const reportedChip = visit.released_by
      ? `<span class="lab-signoff-chip reported">📋 <b>ผู้ตรวจวิเคราะห์ (Report By):</b> ${escapeHtml(visit.released_by)} <small>(${escapeHtml(formatDateTime(visit.released_at))})</small></span>`
      : `<span class="lab-signoff-chip">⏳ <b>ผู้ตรวจวิเคราะห์ (Report By):</b> ยังไม่ได้บันทึก (กด Report ก่อน Approve)</span>`;

    const approvedChip = visit.approved_by
      ? `<span class="lab-signoff-chip approved">✓ <b>ผู้ตรวจสอบ (Approve By):</b> ${escapeHtml(visit.approved_by)} <small>(${escapeHtml(formatDateTime(visit.approved_at))})</small></span>`
      : `<span class="lab-signoff-chip">○ <b>ผู้ตรวจสอบ (Approve By):</b> รอการอนุมัติและส่งเข้า HIS</span>`;

    const hisChip = visit.his_sent_at
      ? `<span class="lab-signoff-chip approved">🏥 <b>HIS:</b> ส่งแล้ว <small>(${escapeHtml(formatDateTime(visit.his_sent_at))})</small></span>`
      : `<span class="lab-signoff-chip">🏥 <b>HIS:</b> ยังไม่ส่ง</span>`;

    const photoHtml = visit.photo_url
      ? `<div class="lab-pt-photo-wrap">
           <img class="lab-pt-photo" src="${escapeHtml(visit.photo_url)}" alt="รูปผู้ป่วย ${escapeHtml(visit.patient_name || visit.hn)}" loading="lazy" />
           <div class="lab-pt-photo-fallback hidden" aria-hidden="true">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.2-3.6 4.2-5.5 8-5.5s6.8 1.9 8 5.5"/></svg>
             <span>ไม่มีรูป</span>
           </div>
         </div>`
      : `<div class="lab-pt-photo-wrap">
           <div class="lab-pt-photo-fallback" aria-hidden="true">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.2-3.6 4.2-5.5 8-5.5s6.8 1.9 8 5.5"/></svg>
             <span>ไม่มีรูป</span>
           </div>
         </div>`;

    const deviceLabel = [
      visit.device_model || visit.device_name || visit.device_code || '—',
      visit.facility_location ? `(${visit.facility_location})` : ''
    ].filter(Boolean).join(' ');

    container.innerHTML = `
      <div class="lab-pt-header">
        ${photoHtml}
        <div class="lab-pt-grid">
          <div class="lab-pt-col">
            <div class="lab-pt-row"><span class="lbl">HN / VN:</span><span class="val highlight">${escapeHtml(visit.hn || '—')} / ${escapeHtml(visit.vn || '—')}</span></div>
            <div class="lab-pt-row"><span class="lbl">ชื่อ-สกุล:</span><span class="val highlight">${escapeHtml(visit.patient_name || '—')}</span></div>
            <div class="lab-pt-row"><span class="lbl">เพศ / อายุ:</span><span class="val">${escapeHtml(visit.sex || '—')} · ${escapeHtml(formatBirthdateAge(visit.birthdate))}</span></div>
            <div class="lab-pt-row"><span class="lbl">AN / Ward:</span><span class="val">${escapeHtml(visit.an || '—')} · ${escapeHtml(visit.ward_name || '—')}</span></div>
          </div>
          <div class="lab-pt-col">
            <div class="lab-pt-row"><span class="lbl">Lab No.:</span><span class="val highlight">${escapeHtml(visit.lab_number || '—')}</span></div>
            <div class="lab-pt-row"><span class="lbl">เครื่อง / แผนก:</span><span class="val" title="${escapeHtml(visit.device_code || '')}">${escapeHtml(deviceLabel)}</span></div>
            <div class="lab-pt-row"><span class="lbl">รายการ Lab:</span><span class="val">${escapeHtml(visit.lab_name || visit.labcode || '—')}</span></div>
            <div class="lab-pt-row"><span class="lbl">แพทย์ / สิทธิ:</span><span class="val">${escapeHtml(visit.clinician || '—')} · ${escapeHtml(visit.patient_type || '—')}</span></div>
          </div>
          <div class="lab-pt-col">
            <div class="lab-pt-row"><span class="lbl">Order Time:</span><span class="val">${escapeHtml(formatDateTime(visit.order_at))}</span></div>
            <div class="lab-pt-row"><span class="lbl">Order By:</span><span class="val">${escapeHtml(visit.order_by || '—')}</span></div>
            <div class="lab-pt-row"><span class="lbl">Receive Time:</span><span class="val">${escapeHtml(formatDateTime(visit.receive_at || visit.received_at))}</span></div>
            <div class="lab-pt-row"><span class="lbl">Receive By:</span><span class="val">${escapeHtml(visit.receive_by || '—')}</span></div>
          </div>
        </div>
      </div>
      ${visit.diag ? `<div class="lab-pt-row" style="margin-top:6px;font-size:12px;"><span class="lbl">Diagnosis:</span><span class="val">${escapeHtml(visit.diag)}</span></div>` : ''}
      <div class="lab-pt-signoff">
        ${workflowBadgeHtml(visit.workflow_status)}
        ${reportedChip}
        ${approvedChip}
        ${hisChip}
      </div>
    `;

    // Fallback กรณีไม่มีไฟล์รูปใน MinIO (404)
    const imgEl = container.querySelector('.lab-pt-photo');
    if (imgEl) {
      imgEl.addEventListener('error', () => {
        imgEl.classList.add('hidden');
        container.querySelector('.lab-pt-photo-fallback')?.classList.remove('hidden');
      }, { once: true });
    }
  }

  function renderEditHistory(edits, activityLogs = []) {
    const editList = Array.isArray(edits) ? edits : [];
    const logList = Array.isArray(activityLogs) ? activityLogs : [];
    const totalCount = editList.length + logList.length;

    const countEl = $('#labHistoryCount');
    const editTabCount = $('#labEditTabCount');
    const logTabCount = $('#labLogTabCount');
    const editBodyEl = $('#labEditHistoryBody');
    const logBodyEl = $('#labActivityLogBody');

    if (countEl) countEl.textContent = String(totalCount);
    if (editTabCount) editTabCount.textContent = String(editList.length);
    if (logTabCount) logTabCount.textContent = String(logList.length);

    if (editBodyEl) {
      if (!editList.length) {
        editBodyEl.innerHTML = '<div class="text-muted" style="padding:8px 4px;">ยังไม่มีประวัติการแก้ไขค่าผลตรวจ</div>';
      } else {
        editBodyEl.innerHTML = `
          <table class="lab-history-table">
            <thead>
              <tr>
                <th>Test</th>
                <th>ค่าเดิม</th>
                <th>ค่าใหม่</th>
                <th>เหตุผล</th>
                <th>ผู้แก้ไข</th>
                <th>เวลา</th>
              </tr>
            </thead>
            <tbody>
              ${editList.map((e) => `
                <tr>
                  <td><b>${escapeHtml(e.test_name)}</b></td>
                  <td>${escapeHtml(e.old_value)}</td>
                  <td class="positive"><b>${escapeHtml(e.new_value)}</b></td>
                  <td>${escapeHtml(e.reason || '—')}</td>
                  <td>${escapeHtml(e.edited_by)}</td>
                  <td>${escapeHtml(formatDateTime(e.edited_at))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;
      }
    }

    if (logBodyEl) {
      if (!logList.length) {
        logBodyEl.innerHTML = '<div class="text-muted" style="padding:8px 4px;">ยังไม่มี Log กิจกรรมสำหรับรายการนี้</div>';
      } else {
        logBodyEl.innerHTML = `
          <table class="lab-history-table">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>กิจกรรม</th>
                <th>รายละเอียด</th>
                <th>เหตุผล</th>
                <th>ผู้ดำเนินการ</th>
              </tr>
            </thead>
            <tbody>
              ${logList.map((l) => `
                <tr>
                  <td style="white-space:nowrap;">${escapeHtml(formatDateTime(l.created_at))}</td>
                  <td><span class="lab-log-badge log-${escapeHtml(String(l.action_type || '').toLowerCase())}">${escapeHtml(l.action_type)}</span></td>
                  <td>${escapeHtml(l.detail || (l.test_name ? `${l.test_name}: ${l.old_value} → ${l.new_value}` : '—'))}</td>
                  <td>${escapeHtml(l.reason || '—')}</td>
                  <td>${escapeHtml(l.actor_name)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;
      }
    }
  }

  function promptReasonModal({ title, description, summaryHtml = '', confirmLabel = 'ยืนยันและบันทึก Log' }) {
    return new Promise((resolve) => {
      const modal = $('#labReasonModal');
      const titleEl = $('#labReasonTitle');
      const descEl = $('#labReasonDesc');
      const sumEl = $('#labReasonSummary');
      const inputEl = $('#labReasonInput');
      const errEl = $('#labReasonError');
      const confirmBtn = $('#labReasonConfirm');
      const cancelBtn = $('#labReasonCancel');
      const closeBtn = $('#labReasonClose');
      const chipsWrap = $('#labReasonChips');

      if (!modal || !inputEl) {
        const fallback = window.prompt(`${title}\n${description}`);
        resolve(fallback && fallback.trim().length >= 2 ? fallback.trim() : null);
        return;
      }

      if (titleEl) titleEl.textContent = title;
      if (descEl) descEl.textContent = description;
      if (sumEl) {
        sumEl.innerHTML = summaryHtml;
        sumEl.classList.toggle('hidden', !summaryHtml);
      }
      if (confirmBtn) confirmBtn.textContent = confirmLabel;
      inputEl.value = '';
      if (errEl) errEl.textContent = '';

      modal.classList.remove('hidden');
      setTimeout(() => inputEl.focus(), 30);

      const cleanup = (val) => {
        modal.classList.add('hidden');
        confirmBtn?.removeEventListener('click', onConfirm);
        cancelBtn?.removeEventListener('click', onCancel);
        closeBtn?.removeEventListener('click', onCancel);
        chipsWrap?.removeEventListener('click', onChipClick);
        modal.removeEventListener('click', onBackdrop);
        resolve(val);
      };

      const onConfirm = () => {
        const reason = inputEl.value.trim();
        if (reason.length < 2) {
          if (errEl) errEl.textContent = 'กรุณาระบุเหตุผลอย่างน้อย 2 ตัวอักษร';
          inputEl.focus();
          return;
        }
        cleanup(reason);
      };
      const onCancel = () => cleanup(null);
      const onBackdrop = (e) => { if (e.target === modal) cleanup(null); };
      const onChipClick = (e) => {
        const btn = e.target.closest('[data-reason]');
        if (!btn) return;
        inputEl.value = btn.dataset.reason || '';
        if (errEl) errEl.textContent = '';
        inputEl.focus();
      };

      confirmBtn?.addEventListener('click', onConfirm);
      cancelBtn?.addEventListener('click', onCancel);
      closeBtn?.addEventListener('click', onCancel);
      chipsWrap?.addEventListener('click', onChipClick);
      modal.addEventListener('click', onBackdrop);
    });
  }

  function markRowDirty(rowData) {
    dirtyItems.set(rowData.item_id, {
      item_id: rowData.item_id,
      result_value: rowData.result_value ?? '',
      flag: rowData.flag ?? '',
      comment: rowData.comment ?? ''
    });
    updateDirtyUI();
  }

  function initItemsTable(items) {
    const host = $('#labItemsTable');
    if (!host || !window.Tabulator) return;

    const rows = (items || []).map((i) => ({
      ...i,
      _orig_result: i.result_value ?? '',
      _orig_flag: i.flag ?? '',
      _orig_comment: i.comment ?? ''
    }));

    if (itemsTable) {
      itemsTable.setData(rows);
      return;
    }

    itemsTable = new window.Tabulator(host, {
      data: rows,
      index: 'item_id',
      layout: 'fitColumns',
      height: `${calcItemsTableHeight()}px`,
      selectableRows: true,
      placeholder: 'ไม่พบรายการผลตรวจ (held_result_items)',
      columns: [
        {
          formatter: 'rowSelection',
          titleFormatter: 'rowSelection',
          width: 46,
          minWidth: 46,
          widthGrow: 0,
          widthShrink: 0,
          resizable: false,
          hozAlign: 'center',
          headerHozAlign: 'center',
          headerSort: false,
          cssClass: 'lab-col-select',
          cellClick: (_e, cell) => cell.getRow().toggleSelect()
        },
        {
          title: 'Test',
          field: 'test_name',
          minWidth: 115,
          headerSort: false,
          formatter: (cell) => `<b>${escapeHtml(cell.getValue())}</b>`
        },
        {
          title: 'Pre 1',
          field: 'pre1',
          width: 78,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => formatPreCell(cell.getValue(), cell.getRow().getData().pre1_at, 1)
        },
        {
          title: 'Pre 2',
          field: 'pre2',
          width: 78,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => formatPreCell(cell.getValue(), cell.getRow().getData().pre2_at, 2)
        },
        {
          title: 'Pre 3',
          field: 'pre3',
          width: 78,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => formatPreCell(cell.getValue(), cell.getRow().getData().pre3_at, 3)
        },
        {
          title: 'Result',
          field: 'result_value',
          minWidth: 96,
          hozAlign: 'center',
          headerSort: false,
          editor: 'input',
          editable: (cell) => canWrite && cell.getRow().getData().action_status !== 'approved',
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const isDirty = dirtyItems.has(d.item_id) && String(d.result_value ?? '') !== String(d._orig_result ?? '');
            cell.getElement().classList.toggle('lab-cell-edited', isDirty);
            return `<b>${escapeHtml(cell.getValue() ?? '')}</b>`;
          }
        },
        {
          title: 'Flag',
          field: 'flag',
          width: 62,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => {
            const val = String(cell.getValue() || '').trim().toUpperCase();
            if (!val) return '<span class="text-muted">—</span>';
            const cls = val === 'H' ? 'lab-flag-H' : (val === 'L' ? 'lab-flag-L' : 'lab-flag-N');
            return `<span class="${cls}">${escapeHtml(val)}</span>`;
          },
          cellClick: (_e, cell) => {
            const d = cell.getRow().getData();
            if (!canWrite || d.action_status === 'approved') return;
            const cur = String(d.flag || '').trim().toUpperCase();
            const next = cur === 'N' ? 'H' : (cur === 'H' ? 'L' : 'N');
            cell.setValue(next, false);
            d.flag = next;
            markRowDirty(d);
            cell.getRow().reformat();
          }
        },
        {
          title: 'Reference',
          field: 'ref_range',
          minWidth: 105,
          hozAlign: 'center',
          headerSort: false
        },
        {
          title: 'Unit',
          field: 'unit',
          width: 76,
          hozAlign: 'center',
          headerSort: false
        },
        {
          title: 'Edit',
          field: 'edit',
          width: 58,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const isEdited = d.edit === 'Y' || dirtyItems.has(d.item_id);
            if (!isEdited) return '<span class="text-muted">N</span>';
            const tip = d.edited_by ? `แก้ไขโดย ${d.edited_by} (${formatDateTime(d.edited_at)})` : 'แก้ไขแล้ว (รอบันทึก)';
            return `<span class="lab-edit-yes" title="${escapeHtml(tip)}">Y</span>`;
          }
        },
        {
          title: 'Status',
          field: 'action_status',
          width: 58,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => itemStatusSquareHtml(cell.getValue())
        },
        {
          title: 'Comment',
          field: 'comment',
          minWidth: 120,
          headerSort: false,
          editor: 'input',
          editable: (cell) => canWrite && cell.getRow().getData().action_status !== 'approved'
        }
      ]
    });

    itemsTable.on('cellEdited', (cell) => {
      const field = cell.getField();
      if (field === 'result_value' || field === 'comment' || field === 'flag') {
        const d = cell.getRow().getData();
        markRowDirty(d);
        cell.getRow().reformat();
      }
    });
  }

  function renderDetail(detail) {
    currentDetail = detail;
    dirtyItems.clear();
    notesDirty = false;

    $('#labEmptyState')?.classList.add('hidden');
    const detailWrap = $('#labDetailContainer');
    if (detailWrap) {
      detailWrap.classList.remove('hidden', 'lab-detail-animate');
      void detailWrap.offsetWidth; // trigger subtle entrance animation
      detailWrap.classList.add('lab-detail-animate');
    }

    renderPatientInfo(detail.visit);
    initItemsTable(detail.items);
    renderEditHistory(detail.edits, detail.activityLogs);
    applyItemSearchFilter();

    const countEl = $('#labItemsCountLabel');
    if (countEl) countEl.textContent = String((detail.items || []).length);

    const commentEl = $('#labCommentInput');
    const reviewEl = $('#labReviewNoteInput');
    if (commentEl) {
      commentEl.value = detail.visit.lab_comment || '';
      commentEl.disabled = !canWrite;
    }
    if (reviewEl) {
      reviewEl.value = detail.visit.review_note || '';
      reviewEl.disabled = !canWrite;
    }

    updateDirtyUI();
    syncVisitRowInList(detail.visit);
    requestAnimationFrame(() => {
      if (itemsTable) {
        itemsTable.setHeight(`${calcItemsTableHeight()}px`);
        itemsTable.redraw(true);
      }
    });
  }

  function applyItemSearchFilter() {
    if (!itemsTable) return;
    const q = ($('#labItemSearchInput')?.value || '').trim().toLowerCase();
    if (!q) {
      itemsTable.clearFilter();
    } else {
      itemsTable.setFilter((data) => {
        const hay = [
          data.test_name,
          data.result_value,
          data.pre1,
          data.flag,
          data.unit,
          data.ref_range,
          data.comment
        ].map((v) => String(v || '').toLowerCase()).join(' ');
        return hay.includes(q);
      });
    }
    const countEl = $('#labItemsCountLabel');
    if (countEl) countEl.textContent = String(itemsTable.getDataCount('active'));
  }

  function handleCheckAllToggle() {
    if (!itemsTable) return;
    const activeRows = itemsTable.getRows('active');
    const selectedRows = itemsTable.getSelectedRows();
    if (activeRows.length > 0 && selectedRows.length >= activeRows.length) {
      itemsTable.deselectRow();
    } else {
      activeRows.forEach((r) => r.select());
    }
  }

  async function handleReset() {
    if (!selectedHeldId || !canWrite || busy) return;
    const hasDirty = dirtyItems.size > 0 || notesDirty;
    if (hasDirty && !currentDetail?.visit?.released_by && !(currentDetail?.items || []).some((i) => i.edit === 'Y')) {
      // มีเฉพาะค่าที่ยังไม่บันทึก — โหลดข้อมูลเดิมกลับมาเลย
      await loadVisitDetail(selectedHeldId);
      notify('ยกเลิกการแก้ไขและคืนค่าเดิมแล้ว');
      return;
    }
    const reason = await promptReasonModal({
      title: 'ระบุเหตุผลในการย้อนกลับค่าเริ่มต้น',
      description: 'ระบบจะคืนค่าผลตรวจกลับเป็นค่าเริ่มต้นจากเครื่องตรวจ และบันทึกประวัติลง Audit Log',
      confirmLabel: 'ยืนยันย้อนกลับค่าเริ่มต้น'
    });
    if (!reason) return;

    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = { ...(itemIds.length ? { itemIds } : {}), reason };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/reset`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify(`ย้อนกลับค่าเริ่มต้นเรียบร้อยแล้ว (${res.data.resetCount || 0} รายการ)`);
    } catch (err) {
      notify(err.message || 'ย้อนกลับค่าเริ่มต้นไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  function handlePrint() {
    const visit = currentDetail?.visit;
    const items = currentDetail?.items || [];
    if (!visit) {
      notify('กรุณาเลือกรายการ Visit ก่อนพิมพ์', true);
      return;
    }
    if (visit.workflow_status !== 'approved' && visit.status !== 'approved') {
      notify('ไม่สามารถพิมพ์ได้ กรุณากด Approve ผลตรวจให้เรียบร้อยก่อน', true);
      return;
    }
    const hospitalName = document.querySelector('#hospitalNameLabel')?.textContent?.trim() || 'WR Link Laboratory';
    const win = window.open('', '_blank', 'width=920,height=740');
    if (!win) {
      notify('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up', true);
      return;
    }
    // บันทึก Log กิจกรรมการพิมพ์
    apiFetch(`/api/lab-receive/visits/${visit.held_id}/log-print`, { method: 'POST', body: {} }).catch(() => {});
    const rowsHtml = items.map((i, idx) => `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td><b>${escapeHtml(i.test_name)}</b></td>
        <td style="text-align:center;font-weight:700;">${escapeHtml(i.result_value)}</td>
        <td style="text-align:center;font-weight:700;color:${i.flag === 'H' ? '#dc2626' : (i.flag === 'L' ? '#d97706' : '#047857')};">${escapeHtml(i.flag || '')}</td>
        <td style="text-align:center;">${escapeHtml(i.ref_range || '')}</td>
        <td style="text-align:center;">${escapeHtml(i.unit || '')}</td>
        <td style="text-align:center;color:#64748b;">${escapeHtml(i.pre1 || '—')}</td>
        <td>${escapeHtml(i.comment || '')}</td>
      </tr>
    `).join('');

    win.document.write(`<!doctype html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <title>ใบรายงานผล Lab — HN ${escapeHtml(visit.hn)} / LN ${escapeHtml(visit.lab_number)}</title>
  <style>
    body { font-family: 'Segoe UI', 'Sarabun', sans-serif; color: #0f172a; margin: 20px 28px; font-size: 13px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1e293b; padding-bottom: 10px; margin-bottom: 12px; }
    .header h2 { margin: 0 0 2px; font-size: 18px; }
    .header small { color: #475569; }
    .pt-box { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 14px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 10px 12px; border-radius: 6px; margin-bottom: 14px; font-size: 12.5px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
    th, td { border: 1px solid #cbd5e1; padding: 5px 8px; }
    th { background: #f1f5f9; font-weight: 700; text-align: center; }
    .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; border-top: 1px solid #cbd5e1; padding-top: 12px; font-size: 12.5px; }
    .comment { margin-bottom: 12px; padding: 8px 10px; border: 1px dashed #cbd5e1; background: #fafafa; }
    @media print { body { margin: 10mm; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h2>${escapeHtml(hospitalName)}</h2>
      <small>ใบรายงานผลการตรวจทางห้องปฏิบัติการ (Laboratory Report)</small>
    </div>
    <div style="text-align:right;">
      <div><b>Lab No.:</b> ${escapeHtml(visit.lab_number || '—')}</div>
      <small>พิมพ์เมื่อ: ${escapeHtml(new Date().toLocaleString('th-TH'))}</small>
    </div>
  </div>
  <div class="pt-box">
    <div><b>HN:</b> ${escapeHtml(visit.hn || '—')}</div>
    <div><b>ชื่อ-สกุล:</b> ${escapeHtml(visit.patient_name || '—')}</div>
    <div><b>เพศ / อายุ:</b> ${escapeHtml(visit.sex || '—')} · ${escapeHtml(formatBirthdateAge(visit.birthdate))}</div>
    <div><b>VN / AN:</b> ${escapeHtml(visit.vn || '—')} / ${escapeHtml(visit.an || '—')}</div>
    <div><b>Ward:</b> ${escapeHtml(visit.ward_name || '—')}</div>
    <div><b>รายการ Lab:</b> ${escapeHtml(visit.lab_name || visit.labcode || '—')}</div>
    <div><b>เครื่องตรวจ:</b> ${escapeHtml(visit.device_code || '—')}</div>
    <div><b>Order Time:</b> ${escapeHtml(formatDateTime(visit.order_at))}</div>
    <div><b>Receive Time:</b> ${escapeHtml(formatDateTime(visit.receive_at || visit.received_at))}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:36px;">#</th>
        <th style="text-align:left;">Test</th>
        <th>Result</th>
        <th style="width:54px;">Flag</th>
        <th>Reference</th>
        <th style="width:74px;">Unit</th>
        <th style="width:74px;">Pre 1</th>
        <th style="text-align:left;">Comment</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  ${visit.lab_comment ? `<div class="comment"><b>Lab Comment:</b> ${escapeHtml(visit.lab_comment)}</div>` : ''}
  <div class="sign">
    <div>
      <b>ผู้ตรวจวิเคราะห์ (Report By):</b> ${escapeHtml(visit.released_by || '—')}<br />
      <small>วันที่/เวลา: ${escapeHtml(formatDateTime(visit.released_at))}</small>
    </div>
    <div>
      <b>ผู้ตรวจสอบ (Approve By):</b> ${escapeHtml(visit.approved_by || '—')}<br />
      <small>วันที่/เวลา: ${escapeHtml(formatDateTime(visit.approved_at))}</small>
    </div>
  </div>
  <script>window.onload = function(){ setTimeout(function(){ window.print(); }, 250); };</script>
</body>
</html>`);
    win.document.close();
  }

  function syncVisitRowInList(updatedVisit) {
    if (!updatedVisit) return;
    const idx = visitsCache.findIndex((v) => v.held_id === updatedVisit.held_id);
    if (idx >= 0) {
      visitsCache[idx] = { ...visitsCache[idx], ...updatedVisit };
    }
    updateSummaryStats(visitsCache);
    if (visitTable) {
      const row = visitTable.getRow(updatedVisit.held_id);
      if (row) {
        row.update(updatedVisit);
        row.reformat();
      }
    }
  }

  async function loadVisitDetail(heldId) {
    if (!heldId) return;
    selectedHeldId = heldId;
    try {
      const res = await apiFetch(`/api/lab-receive/visits/${heldId}`);
      renderDetail(res.data);
    } catch (err) {
      notify(err.message || 'โหลดรายละเอียดผลตรวจไม่สำเร็จ', true);
    }
  }

  function initVisitTable(data) {
    const host = $('#labVisitTable');
    if (!host || !window.Tabulator) return;

    if (visitTable) {
      visitTable.setData(data);
      if (selectedHeldId) {
        const row = visitTable.getRow(selectedHeldId);
        if (row) row.select();
      }
      return;
    }

    visitTable = new window.Tabulator(host, {
      data,
      index: 'held_id',
      layout: 'fitColumns',
      height: `${calcVisitTableHeight()}px`,
      selectableRows: 1,
      placeholder: 'ไม่พบรายการ Visit ในช่วงเวลาที่เลือก',
      columns: [
        {
          title: 'สถานะ',
          field: 'workflow_status',
          width: 56,
          hozAlign: 'center',
          formatter: (cell) => workflowSquareHtml(cell.getValue())
        },
        {
          title: 'HN',
          field: 'hn',
          width: 82,
          formatter: (cell) => `<b>${escapeHtml(cell.getValue() || '—')}</b>`
        },
        {
          title: 'ชื่อผู้ป่วย',
          field: 'patient_name',
          minWidth: 130,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const sub = [d.vn ? `VN:${d.vn}` : '', d.lab_number ? `LN:${d.lab_number}` : ''].filter(Boolean).join(' · ');
            return `<div><b>${escapeHtml(d.patient_name || 'ไม่ระบุชื่อ')}</b><div class="text-muted" style="font-size:11px;">${escapeHtml(sub || d.device_code || '')}</div></div>`;
          }
        },
        {
          title: 'เครื่อง / แผนก',
          field: 'device_code',
          minWidth: 112,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const loc = d.facility_location || d.device_code || '—';
            const sub = d.device_model ? `${d.device_model}${d.lab_name ? ' · ' + d.lab_name : ''}` : (d.lab_name || d.device_code || '');
            return `<div title="${escapeHtml(d.device_code || '')}"><b>${escapeHtml(loc)}</b><div class="text-muted" style="font-size:11px;">${escapeHtml(sub)}</div></div>`;
          }
        },
        {
          title: 'เวลารับ',
          field: 'received_at',
          width: 108,
          hozAlign: 'center',
          formatter: (cell) => `<span style="font-size:11.5px;">${escapeHtml(formatDateTime(cell.getValue()))}</span>`
        },
        {
          title: 'Blood Gas',
          field: 'approved_items',
          width: 78,
          hozAlign: 'center',
          headerHozAlign: 'center',
          headerSort: false,
          formatter: (cell) => bloodGasBarHtml(cell.getRow().getData())
        }
      ]
    });

    visitTable.on('rowClick', (_e, row) => {
      const d = row.getData();
      if (!d?.held_id) return;
      if (dirtyItems.size > 0 || notesDirty) {
        if (!window.confirm('มีการแก้ไขที่ยังไม่ได้บันทึก ต้องการเปลี่ยนรายการหรือไม่?')) return;
      }
      visitTable.deselectRow();
      row.select();
      $('#labVisitTable')?.focus({ preventScroll: true });
      loadVisitDetail(d.held_id);
    });
  }

  function moveVisitSelection(delta) {
    if (!visitTable) return;
    const rows = visitTable.getRows('active');
    if (!rows.length) return;

    const selected = visitTable.getSelectedRows();
    let idx = selected.length
      ? rows.findIndex((r) => r.getData()?.held_id === selected[0].getData()?.held_id)
      : (delta > 0 ? -1 : rows.length);

    const nextIdx = Math.max(0, Math.min(rows.length - 1, idx + delta));
    if (nextIdx === idx && selected.length) return;

    if (dirtyItems.size > 0 || notesDirty) {
      if (!window.confirm('มีการแก้ไขที่ยังไม่ได้บันทึก ต้องการเปลี่ยนรายการหรือไม่?')) return;
    }

    const targetRow = rows[nextIdx];
    const targetData = targetRow?.getData();
    if (!targetData?.held_id) return;

    visitTable.deselectRow();
    targetRow.select();
    targetRow.scrollTo('nearest', false).catch(() => {});

    clearTimeout(navDebounceTimer);
    navDebounceTimer = setTimeout(() => {
      loadVisitDetail(targetData.held_id);
    }, 160);
  }

  async function loadVisits() {
    const params = new URLSearchParams();
    const from = $('#labFilterFrom')?.value;
    const to = $('#labFilterTo')?.value;
    const status = $('#labStatusFilter')?.value;
    const searchField = $('#labSearchField')?.value;
    const search = $('#labSearchValue')?.value?.trim();

    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (status && status !== 'All') params.set('status', status);
    if (searchField) params.set('searchField', searchField);
    if (search) params.set('search', search);

    try {
      const res = await apiFetch(`/api/lab-receive/visits?${params.toString()}`);
      visitsCache = res.data || [];
      updateSummaryStats(visitsCache);
      initVisitTable(visitsCache);

      // หากยังไม่ได้เลือก visit และมีรายการอยู่ ให้เลือกรายการแรกอัตโนมัติ
      if (!selectedHeldId && visitsCache.length > 0) {
        const firstId = visitsCache[0].held_id;
        const firstRow = visitTable?.getRow(firstId);
        if (firstRow) firstRow.select();
        await loadVisitDetail(firstId);
      }
    } catch (err) {
      notify(err.message || 'โหลดรายการ Visit ไม่สำเร็จ', true);
    }
  }

  function getSelectedItemIds() {
    if (!itemsTable) return [];
    return itemsTable.getSelectedRows().map((r) => r.getData()?.item_id).filter(Boolean);
  }

  async function handleSave() {
    if (!selectedHeldId || !canWrite || busy) return;
    busy = true;
    updateActionButtons();
    try {
      const payload = {
        items: [...dirtyItems.values()],
        lab_comment: $('#labCommentInput')?.value ?? '',
        review_note: $('#labReviewNoteInput')?.value ?? ''
      };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/save`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify(`บันทึกการแก้ไขเรียบร้อยแล้ว (${res.data.updatedCount || 0} รายการ)`);
    } catch (err) {
      notify(err.message || 'บันทึกการแก้ไขไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  async function handleReport() {
    if (!selectedHeldId || !canWrite || busy) return;

    // ตรวจสอบว่ามีการแก้ไขค่าผลตรวจหรือไม่ — หากมี ต้องระบุเหตุผลเพื่อบันทึก Audit Trail
    const changedValues = [];
    const origItems = currentDetail?.items || [];
    for (const patch of dirtyItems.values()) {
      const orig = origItems.find((i) => i.item_id === patch.item_id);
      if (orig && String(patch.result_value ?? '').trim() !== String(orig.result_value ?? '').trim()) {
        changedValues.push({
          test_name: orig.test_name,
          old_value: orig.result_value ?? '',
          new_value: patch.result_value ?? ''
        });
      }
    }

    let editReason = '';
    if (changedValues.length > 0) {
      const summaryHtml = changedValues
        .map((c) => `<div>• <b>${escapeHtml(c.test_name)}</b>: <span>${escapeHtml(c.old_value)}</span> → <b class="positive">${escapeHtml(c.new_value)}</b></div>`)
        .join('');
      const reason = await promptReasonModal({
        title: 'ระบุเหตุผลในการแก้ไขค่าผลตรวจ',
        description: `พบการแก้ไขค่าผลตรวจจำนวน ${changedValues.length} รายการ กรุณาระบุเหตุผลก่อนบันทึกและรายงานผล (Report)`,
        summaryHtml,
        confirmLabel: 'บันทึกเหตุผลและ Report'
      });
      if (!reason) return;
      editReason = reason;
    }

    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = {
        ...(itemIds.length ? { itemIds } : {}),
        items: [...dirtyItems.values()],
        ...(editReason ? { edit_reason: editReason } : {}),
        lab_comment: $('#labCommentInput')?.value ?? '',
        review_note: $('#labReviewNoteInput')?.value ?? ''
      };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/report`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify(`บันทึกผู้ตรวจวิเคราะห์ (Report By: ${res.data.visit.released_by}) เรียบร้อยแล้ว — กด Approve เพื่อส่งเข้า HIS`);
    } catch (err) {
      notify(err.message || 'รายงานผลไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  async function handleApprove() {
    if (!selectedHeldId || !canWrite || busy) return;
    const visit = currentDetail?.visit;
    if (!visit?.released_by) {
      notify('กรุณากดปุ่ม Report เพื่อรายงานผลก่อนทำการ Approve', true);
      return;
    }
    if (dirtyItems.size > 0 || notesDirty) {
      notify('มีการแก้ไขที่ยังไม่ Report กรุณากดปุ่ม Report ก่อนทำการ Approve', true);
      return;
    }

    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = {
        ...(itemIds.length ? { itemIds } : {}),
        review_note: $('#labReviewNoteInput')?.value ?? ''
      };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/approve`, { method: 'POST', body: payload });
      renderDetail(res.data);
      const hs = res.data.hisSync;
      const hisNote = hs?.synced
        ? ` · บันทึกเข้า HIS แล้ว (lbbk + labresult ${hs.labresultUpserted} รายการ)`
        : (hs?.reason ? ` · HIS: ${hs.reason}` : '');
      notify(`บันทึกผู้ตรวจสอบ (Approve By: ${res.data.visit.approved_by}) เรียบร้อยแล้ว${hisNote}`);
    } catch (err) {
      notify(err.message || 'อนุมัติผลไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  async function handleUnapprove() {
    if (!selectedHeldId || !canWrite || busy) return;
    const reason = await promptReasonModal({
      title: 'ระบุเหตุผลในการยกเลิก Approve (เพื่อขอแก้ไขผล)',
      description: 'รายการนี้ถูก Approve แล้ว หากต้องการปลดล็อกเพื่อแก้ไขผล จำเป็นต้องระบุเหตุผลเพื่อบันทึกใน Audit Log',
      confirmLabel: 'ยืนยัน Unapprove'
    });
    if (!reason) return;

    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = { ...(itemIds.length ? { itemIds } : {}), reason };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/unapprove`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify('ยกเลิกการ Approve และบันทึก Log เหตุผลเรียบร้อยแล้ว — สามารถแก้ไขผลและกด Report ใหม่ได้');
    } catch (err) {
      notify(err.message || 'ยกเลิกการ Approve ไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  function bindEvents() {
    $('#labApplyFilterBtn')?.addEventListener('click', loadVisits);
    $('#labRefreshVisitsBtn')?.addEventListener('click', async () => {
      await loadVisits();
      if (selectedHeldId) await loadVisitDetail(selectedHeldId);
    });
    $('#labClearSearchBtn')?.addEventListener('click', () => {
      const el = $('#labSearchValue');
      if (el) el.value = '';
      loadVisits();
    });
    $('#labSearchValue')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loadVisits();
    });
    $('#labStatusFilter')?.addEventListener('change', loadVisits);

    $('#labSaveBtn')?.addEventListener('click', handleSave);
    $('#labReportBtn')?.addEventListener('click', handleReport);
    $('#labApproveBtn')?.addEventListener('click', handleApprove);
    $('#labUnapproveBtn')?.addEventListener('click', handleUnapprove);
    $('#labResetBtn')?.addEventListener('click', handleReset);
    $('#labPrintBtn')?.addEventListener('click', handlePrint);
    $('#labCheckAllBtn')?.addEventListener('click', handleCheckAllToggle);

    $('#labItemSearchInput')?.addEventListener('input', applyItemSearchFilter);
    $('#labItemSearchClear')?.addEventListener('click', () => {
      const el = $('#labItemSearchInput');
      if (el) el.value = '';
      applyItemSearchFilter();
    });

    $('#labHistoryBtn')?.addEventListener('click', () => {
      $('#labEditHistoryPanel')?.classList.toggle('hidden');
    });
    $('#labCloseHistoryBtn')?.addEventListener('click', () => {
      $('#labEditHistoryPanel')?.classList.add('hidden');
    });
    document.querySelectorAll('[data-history-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.historyTab;
        document.querySelectorAll('[data-history-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        $('#labEditHistoryBody')?.classList.toggle('hidden', tab !== 'edits');
        $('#labActivityLogBody')?.classList.toggle('hidden', tab !== 'logs');
      });
    });

    const onNoteInput = () => { notesDirty = true; updateDirtyUI(); };
    $('#labCommentInput')?.addEventListener('input', onNoteInput);
    $('#labReviewNoteInput')?.addEventListener('input', onNoteInput);

    // รองรับคีย์ลัด (ลูกศรขึ้น/ลง, F3:Report, F4:Approve, F5:Refresh, F6:Print)
    document.addEventListener('keydown', (e) => {
      if ($('#labReceiveView')?.classList.contains('hidden')) return;

      if (e.key === 'F3') { e.preventDefault(); if (!$('#labReportBtn')?.disabled) handleReport(); return; }
      if (e.key === 'F4') { e.preventDefault(); if (!$('#labApproveBtn')?.disabled) handleApprove(); return; }
      if (e.key === 'F5') { e.preventDefault(); loadVisits(); return; }
      if (e.key === 'F6') { e.preventDefault(); if (!$('#labPrintBtn')?.disabled) handlePrint(); return; }

      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const active = document.activeElement;
      const tag = active?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || active?.isContentEditable) return;
      if (active?.closest('#labItemsTable')) return;
      e.preventDefault();
      moveVisitSelection(e.key === 'ArrowDown' ? 1 : -1);
    });
  }

  async function init() {
    if (!initialized) {
      initialized = true;
      const today = new Date();
      const from = new Date(today);
      from.setDate(from.getDate() - 30);
      const fromEl = $('#labFilterFrom');
      const toEl = $('#labFilterTo');
      if (fromEl && !fromEl.value) fromEl.value = toLocalIsoDate(from);
      if (toEl && !toEl.value) toEl.value = toLocalIsoDate(today);
      bindEvents();
    }
    await loadVisits();
    requestAnimationFrame(() => {
      redraw();
    });
  }

  function redraw() {
    if (visitTable) {
      visitTable.setHeight(`${calcVisitTableHeight()}px`);
      visitTable.redraw(true);
    }
    if (itemsTable) {
      itemsTable.setHeight(`${calcItemsTableHeight()}px`);
      itemsTable.redraw(true);
    }
  }

  window.LabReceiveUI = { init, redraw, loadVisits };
})();
