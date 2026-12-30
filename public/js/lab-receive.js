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
    const saveBtn = $('#labSaveBtn');
    if (badge) badge.classList.toggle('hidden', !hasDirty);
    if (saveBtn) saveBtn.classList.toggle('lab-save-pulse', hasDirty);
    updateActionButtons();
  }

  function updateActionButtons() {
    const visit = currentDetail?.visit;
    const items = currentDetail?.items || [];
    const saveBtn = $('#labSaveBtn');
    const reportBtn = $('#labReportBtn');
    const approveBtn = $('#labApproveBtn');
    const unapproveBtn = $('#labUnapproveBtn');

    if (!visit || !canWrite) {
      [saveBtn, reportBtn, approveBtn, unapproveBtn].forEach((btn) => { if (btn) btn.disabled = true; });
      return;
    }

    const hasDirty = dirtyItems.size > 0 || notesDirty;
    const hasNonApproved = items.some((i) => i.action_status !== 'approved');
    const hasReleased = items.some((i) => i.action_status === 'released');
    const hasApproved = items.some((i) => i.action_status === 'approved');
    const isReported = Boolean(visit.released_by && String(visit.released_by).trim());

    if (saveBtn) saveBtn.disabled = busy || !hasDirty;
    if (reportBtn) reportBtn.disabled = busy || (!hasNonApproved && !hasDirty);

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
        approveBtn.title = 'อนุมัติผลตรวจ (อัปเดต Approve By เป็นผู้ใช้ที่ login ปัจจุบัน)';
      }
    }

    if (unapproveBtn) unapproveBtn.disabled = busy || !hasApproved;
  }

  function renderPatientInfo(visit) {
    const container = $('#labPtInfo');
    if (!container) return;

    const reportedChip = visit.released_by
      ? `<span class="lab-signoff-chip reported">📋 <b>Report By:</b> ${escapeHtml(visit.released_by)} <small>(${escapeHtml(formatDateTime(visit.released_at))})</small></span>`
      : `<span class="lab-signoff-chip">⏳ <b>Report By:</b> ยังไม่ได้รายงานผล (กรุณากด Report ก่อน Approve)</span>`;

    const approvedChip = visit.approved_by
      ? `<span class="lab-signoff-chip approved">✓ <b>Approve By:</b> ${escapeHtml(visit.approved_by)} <small>(${escapeHtml(formatDateTime(visit.approved_at))})</small></span>`
      : `<span class="lab-signoff-chip">○ <b>Approve By:</b> รอการอนุมัติ</span>`;

    container.innerHTML = `
      <div class="lab-pt-grid">
        <div class="lab-pt-col">
          <div class="lab-pt-row"><span class="lbl">HN / VN:</span><span class="val highlight">${escapeHtml(visit.hn || '—')} / ${escapeHtml(visit.vn || '—')}</span></div>
          <div class="lab-pt-row"><span class="lbl">ชื่อ-สกุล:</span><span class="val highlight">${escapeHtml(visit.patient_name || '—')}</span></div>
          <div class="lab-pt-row"><span class="lbl">เพศ / อายุ:</span><span class="val">${escapeHtml(visit.sex || '—')} · ${escapeHtml(formatBirthdateAge(visit.birthdate))}</span></div>
          <div class="lab-pt-row"><span class="lbl">AN / Ward:</span><span class="val">${escapeHtml(visit.an || '—')} · ${escapeHtml(visit.ward_name || '—')}</span></div>
        </div>
        <div class="lab-pt-col">
          <div class="lab-pt-row"><span class="lbl">Lab No.:</span><span class="val highlight">${escapeHtml(visit.lab_number || '—')}</span></div>
          <div class="lab-pt-row"><span class="lbl">เครื่องตรวจ:</span><span class="val">${escapeHtml(visit.device_code || '—')}</span></div>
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
      ${visit.diag ? `<div class="lab-pt-row" style="margin-top:6px;font-size:12px;"><span class="lbl">Diagnosis:</span><span class="val">${escapeHtml(visit.diag)}</span></div>` : ''}
      <div class="lab-pt-signoff">
        ${workflowBadgeHtml(visit.workflow_status)}
        ${reportedChip}
        ${approvedChip}
      </div>
    `;
  }

  function renderEditHistory(edits) {
    const list = Array.isArray(edits) ? edits : [];
    const countEl = $('#labHistoryCount');
    const bodyEl = $('#labEditHistoryBody');
    if (countEl) countEl.textContent = String(list.length);
    if (!bodyEl) return;

    if (!list.length) {
      bodyEl.innerHTML = '<div class="text-muted" style="padding:8px 4px;">ยังไม่มีประวัติการแก้ไขค่าผลตรวจ</div>';
      return;
    }

    bodyEl.innerHTML = `
      <table class="lab-history-table">
        <thead>
          <tr>
            <th>Test</th>
            <th>ค่าเดิม</th>
            <th>ค่าใหม่</th>
            <th>ผู้แก้ไข</th>
            <th>เวลา</th>
          </tr>
        </thead>
        <tbody>
          ${list.map((e) => `
            <tr>
              <td><b>${escapeHtml(e.test_name)}</b></td>
              <td>${escapeHtml(e.old_value)}</td>
              <td class="positive"><b>${escapeHtml(e.new_value)}</b></td>
              <td>${escapeHtml(e.edited_by)}</td>
              <td>${escapeHtml(formatDateTime(e.edited_at))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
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
      height: '430px',
      selectableRows: true,
      placeholder: 'ไม่พบรายการผลตรวจ (held_result_items)',
      columns: [
        {
          formatter: 'rowSelection',
          titleFormatter: 'rowSelection',
          width: 42,
          hozAlign: 'center',
          headerSort: false,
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
          title: 'Pre',
          field: 'previous_result',
          width: 72,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => `<span class="text-muted">${escapeHtml(cell.getValue() || '—')}</span>`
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
          width: 102,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => itemStatusBadgeHtml(cell.getValue())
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
    $('#labDetailContainer')?.classList.remove('hidden');

    renderPatientInfo(detail.visit);
    initItemsTable(detail.items);
    renderEditHistory(detail.edits);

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
      height: '580px',
      selectableRows: 1,
      placeholder: 'ไม่พบรายการ Visit ในช่วงเวลาที่เลือก',
      columns: [
        {
          title: 'สถานะ',
          field: 'workflow_status',
          width: 96,
          hozAlign: 'center',
          formatter: (cell) => workflowBadgeHtml(cell.getValue())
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
          title: 'เครื่อง / Lab',
          field: 'device_code',
          minWidth: 105,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<div>${escapeHtml(d.device_code || '—')}<div class="text-muted" style="font-size:11px;">${escapeHtml(d.lab_name || '')}</div></div>`;
          }
        },
        {
          title: 'ผล',
          field: 'approved_items',
          width: 60,
          hozAlign: 'center',
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<span title="อนุมัติแล้ว ${d.approved_items} / รายงานแล้ว ${d.reported_items} / ทั้งหมด ${d.total_items}">${d.approved_items}/${d.total_items}</span>`;
          }
        },
        {
          title: 'เวลารับ',
          field: 'received_at',
          width: 112,
          hozAlign: 'center',
          formatter: (cell) => `<span style="font-size:11.5px;">${escapeHtml(formatDateTime(cell.getValue()))}</span>`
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
      loadVisitDetail(d.held_id);
    });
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
    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = {
        ...(itemIds.length ? { itemIds } : {}),
        items: [...dirtyItems.values()],
        lab_comment: $('#labCommentInput')?.value ?? '',
        review_note: $('#labReviewNoteInput')?.value ?? ''
      };
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/report`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify(`รายงานผล (Report) เรียบร้อยแล้วโดย ${res.data.visit.released_by}`);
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
      notify(`อนุมัติผล (Approve) เรียบร้อยแล้วโดย ${res.data.visit.approved_by}`);
    } catch (err) {
      notify(err.message || 'อนุมัติผลไม่สำเร็จ', true);
    } finally {
      busy = false;
      updateActionButtons();
    }
  }

  async function handleUnapprove() {
    if (!selectedHeldId || !canWrite || busy) return;
    busy = true;
    updateActionButtons();
    try {
      const itemIds = getSelectedItemIds();
      const payload = itemIds.length ? { itemIds } : {};
      const res = await apiFetch(`/api/lab-receive/visits/${selectedHeldId}/unapprove`, { method: 'POST', body: payload });
      renderDetail(res.data);
      notify('ยกเลิกการ Approve เรียบร้อยแล้ว');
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

    $('#labHistoryBtn')?.addEventListener('click', () => {
      $('#labEditHistoryPanel')?.classList.toggle('hidden');
    });
    $('#labCloseHistoryBtn')?.addEventListener('click', () => {
      $('#labEditHistoryPanel')?.classList.add('hidden');
    });

    const onNoteInput = () => { notesDirty = true; updateDirtyUI(); };
    $('#labCommentInput')?.addEventListener('input', onNoteInput);
    $('#labReviewNoteInput')?.addEventListener('input', onNoteInput);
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
      visitTable?.redraw(true);
      itemsTable?.redraw(true);
    });
  }

  function redraw() {
    visitTable?.redraw(true);
    itemsTable?.redraw(true);
  }

  window.LabReceiveUI = { init, redraw, loadVisits };
})();
