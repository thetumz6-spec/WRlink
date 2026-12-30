// Settings UI: น้ำยาควบคุม/Lot/ค่าเป้าหมาย, Tests & เกณฑ์ (TEa/Westgard), แหล่งข้อมูล, ผู้ใช้
window.SettingsUI = (() => {
  function readSession() {
    try {
      return JSON.parse(localStorage.getItem('bloodgas_qc_session') || 'null');
    } catch {
      return null;
    }
  }

  const session = readSession();
  const $ = (selector) => document.querySelector(selector);
  const canWrite = Boolean(session?.user?.role && session.user.role !== 'viewer');
  const isAdmin = session?.user?.role === 'admin';

  const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

  const fmt = (value, decimals = 2) => {
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    return Number.isFinite(num) ? num.toFixed(decimals) : '—';
  };

  async function api(path, { method = 'GET', body, signal } = {}) {
    if (!session?.token) {
      localStorage.removeItem('bloodgas_qc_session');
      window.location.href = '/login.html';
      throw new Error('session หมดอายุ');
    }
    let response;
    try {
      response = await fetch(path, {
        method,
        signal,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${session.token}`
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาลองใหม่อีกครั้ง');
    }
    const result = await response.json().catch(() => null);
    if (response.status === 401) {
      localStorage.removeItem('bloodgas_qc_session');
      window.location.href = '/login.html';
      throw new Error('session หมดอายุ');
    }
    if (!response.ok || !result || result.status === 'error') {
      throw new Error(result?.message || (response.status >= 500 ? 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' : 'เกิดข้อผิดพลาด'));
    }
    return result;
  }

  function toast(message, isError = false) {
    if (window.AppUI?.toast) {
      window.AppUI.toast(message, isError);
      return;
    }
    const element = $('#toast');
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('toast-error', isError);
    element.classList.remove('hidden');
    clearTimeout(element._timer);
    element._timer = setTimeout(() => element.classList.add('hidden'), 3200);
  }

  function syncBodyScroll() {
    const anyModalOpen = !$('#qcDetailModal')?.classList.contains('hidden')
      || !$('#formModal')?.classList.contains('hidden');
    document.body.style.overflow = anyModalOpen ? 'hidden' : '';
  }

  function renderLoadingCard(container, title) {
    if (!container) return;
    container.innerHTML = `<section class="table-card"><div class="section-heading"><div><h3>${escapeHtml(title)}</h3><span>กำลังโหลดข้อมูล...</span></div></div><p class="text-muted">กำลังดึงข้อมูลจากเซิร์ฟเวอร์...</p></section>`;
  }

  function renderErrorCard(container, title, message, onRetry) {
    if (!container) return;
    container.innerHTML = `<section class="table-card"><div class="section-heading"><div><h3>${escapeHtml(title)}</h3><span>ไม่สามารถโหลดข้อมูลได้</span></div><button class="secondary-button" type="button" data-retry>ลองใหม่</button></div><p class="text-muted">${escapeHtml(message || 'เกิดข้อผิดพลาดในการโหลดข้อมูล')}</p></section>`;
    container.querySelector('[data-retry]')?.addEventListener('click', onRetry);
  }

  // ---------- generic form modal ----------
  const formModal = $('#formModal');
  const formModalBody = $('#formModalBody');
  const saveFormBtn = $('#saveFormModal');
  const cancelFormBtn = $('#cancelFormModal');
  const closeFormBtn = $('#closeFormModal');
  const defaultSaveBtnHtml = saveFormBtn ? saveFormBtn.innerHTML : 'บันทึก <span>→</span>';

  let onSave = null;
  let isSaving = false;
  let lastFocusedElement = null;

  function setSavingState(pending) {
    isSaving = pending;
    if (saveFormBtn) {
      saveFormBtn.disabled = pending;
      saveFormBtn.setAttribute('aria-busy', pending ? 'true' : 'false');
      if (pending) saveFormBtn.textContent = 'กำลังบันทึก...';
      else saveFormBtn.innerHTML = defaultSaveBtnHtml;
    }
    if (cancelFormBtn) cancelFormBtn.disabled = pending;
    if (closeFormBtn) closeFormBtn.disabled = pending;
  }

  function getFocusable(container) {
    if (!container) return [];
    return [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null);
  }

  function openFormModal({ kicker = 'SETTINGS', title, bodyHtml, save }) {
    if (!formModal || !formModalBody) return;
    lastFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const kickerEl = $('#formModalKicker');
    const titleEl = $('#formModalTitle');
    if (kickerEl) kickerEl.textContent = kicker;
    if (titleEl) titleEl.textContent = title;
    formModalBody.innerHTML = bodyHtml;
    onSave = save;
    setSavingState(false);
    formModal.classList.remove('hidden');
    syncBodyScroll();
    const firstField = formModalBody.querySelector('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])');
    (firstField || closeFormBtn)?.focus();
  }

  function closeFormModal(force = false) {
    if (isSaving && !force) return;
    if (!formModal) return;
    formModal.classList.add('hidden');
    if (formModalBody) formModalBody.innerHTML = '';
    onSave = null;
    setSavingState(false);
    syncBodyScroll();
    if (lastFocusedElement && document.contains(lastFocusedElement)) {
      lastFocusedElement.focus();
    }
    lastFocusedElement = null;
  }

  async function handleFormSave() {
    if (isSaving) return;
    if (!onSave) {
      closeFormModal();
      return;
    }
    setSavingState(true);
    try {
      await onSave();
      closeFormModal(true);
    } catch (error) {
      toast(error.message || 'บันทึกไม่สำเร็จ', true);
      setSavingState(false);
    }
  }

  closeFormBtn?.addEventListener('click', () => closeFormModal());
  cancelFormBtn?.addEventListener('click', () => closeFormModal());
  formModal?.addEventListener('click', (event) => {
    if (event.target.id === 'formModal') closeFormModal();
  });
  saveFormBtn?.addEventListener('click', handleFormSave);

  formModal?.addEventListener('keydown', (event) => {
    if (formModal.classList.contains('hidden')) return;
    if (event.key === 'Tab') {
      const focusable = getFocusable(formModal);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    } else if (event.key === 'Enter' && event.target instanceof HTMLElement) {
      const tag = event.target.tagName;
      if (tag === 'INPUT' && event.target.type !== 'checkbox' && event.target.type !== 'button') {
        event.preventDefault();
        handleFormSave();
      }
    }
  });

  const field = (label, inputHtml) => `<label class="form-field"><span>${escapeHtml(label)}</span>${inputHtml}</label>`;
  const input = (name, value = '', type = 'text', extra = '') =>
    `<input name="${escapeHtml(name)}" type="${escapeHtml(type)}" value="${escapeHtml(value ?? '')}" ${extra} />`;
  const select = (name, options, value) =>
    `<select name="${escapeHtml(name)}">${options.map((option) => {
      const [val, label] = Array.isArray(option) ? option : [option, option];
      return `<option value="${escapeHtml(val)}" ${String(val) === String(value) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('')}</select>`;

  const expiryChip = (lot) => {
    const days = lot.days_to_expiry;
    if (lot.computed_status === 'expired' || (days !== null && days !== undefined && days < 0)) {
      return '<span class="expiry-chip danger">หมดอายุแล้ว</span>';
    }
    if (days !== null && days !== undefined && days <= 30) {
      return `<span class="expiry-chip warn">อีก ${escapeHtml(days)} วัน</span>`;
    }
    return `<span class="expiry-chip ok">${days === null || days === undefined ? '—' : `อีก ${escapeHtml(days)} วัน`}</span>`;
  };

  // Race-condition sequence counters per view
  const renderSeq = { materials: 0, analytes: 0, sources: 0, users: 0 };

  // ================= น้ำยาควบคุม / Lot =================
  let materialsCache = [];
  let lotsCache = [];
  let kvCache = {};

  async function renderMaterials() {
    const seq = ++renderSeq.materials;
    const container = $('#materialsContent');
    if (!container) return;
    if (!materialsCache.length && !lotsCache.length) {
      renderLoadingCard(container, 'น้ำยาควบคุม (Control materials)');
    }
    try {
      const [materials, lots, kv] = await Promise.all([
        api('/api/settings/materials'),
        api('/api/settings/lots'),
        api('/api/settings/kv')
      ]);
      if (seq !== renderSeq.materials) return;

      materialsCache = materials.data || [];
      lotsCache = lots.data || [];
      kvCache = kv.data || {};

      const writeButtons = canWrite
        ? '<div class="section-actions"><button class="secondary-button" type="button" id="addMaterialBtn">+ เพิ่มน้ำยาควบคุม</button><button class="secondary-button" type="button" id="addLotBtn">+ เพิ่ม Lot</button></div>'
        : '';

      const materialRows = materialsCache.length
        ? materialsCache.map((m) => `<tr>
            <td><b>${escapeHtml(m.name)}</b></td>
            <td>${escapeHtml(m.manufacturer || '—')}</td>
            <td>${escapeHtml(m.cat_no || '—')}</td>
            <td>${escapeHtml(m.matrix || '—')}</td>
            <td>${escapeHtml(m.lot_count ?? 0)}</td>
            <td>${escapeHtml(m.nearest_expiry || '—')}</td>
            <td>${m.is_active ? '<span class="status-badge status-pass">ใช้งาน</span>' : '<span class="status-badge status-review">ปิด</span>'}</td>
          </tr>`).join('')
        : '<tr><td colspan="7" class="text-muted">ยังไม่มีรายการน้ำยาควบคุม</td></tr>';

      const lotRows = lotsCache.length
        ? lotsCache.map((lot) => `<tr>
            <td><b>${escapeHtml(lot.lot_number)}</b></td>
            <td>${escapeHtml(lot.qc_name || '—')}</td>
            <td>${escapeHtml(lot.material_name || '—')}</td>
            <td>${escapeHtml(lot.opened_date || '—')}</td>
            <td>${escapeHtml(lot.expiry_date || '—')}</td>
            <td>${expiryChip(lot)}</td>
            <td>${lot.computed_status === 'active'
              ? '<span class="status-badge status-pass">active</span>'
              : `<span class="status-badge ${lot.computed_status === 'expired' ? 'status-out' : 'status-review'}">${escapeHtml(lot.computed_status || '—')}</span>`}</td>
            <td>${escapeHtml(lot.target_count ?? 0)} รายการ</td>
            <td class="table-actions">${canWrite
              ? `<button class="text-button" type="button" data-targets="${escapeHtml(lot.id)}">ค่าเป้าหมาย</button><button class="text-button" type="button" data-edit-lot="${escapeHtml(lot.id)}">แก้ไข</button>`
              : '—'}</td>
          </tr>`).join('')
        : '<tr><td colspan="9" class="text-muted">ยังไม่มีรายการ Lot</td></tr>';

      container.innerHTML = `
        <div class="settings-grid">
          <section class="table-card"><div class="section-heading"><div><h3>น้ำยาควบคุม (Control materials)</h3><span>รายการน้ำยา QC ที่ใช้กับเครื่อง blood gas</span></div></div>
            <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>ชื่อน้ำยา</th><th>ผู้ผลิต</th><th>Cat. No.</th><th>Matrix</th><th>จำนวน Lot</th><th>Lot ใกล้หมดอายุ</th><th>สถานะ</th></tr></thead><tbody>
            ${materialRows}
            </tbody></table></div>${writeButtons}</section>
          <section class="table-card"><div class="section-heading"><div><h3>Lot ของน้ำยา</h3><span>เลข lot, วันหมดอายุ และค่าเป้าหมายต่อ level (Quoted)</span></div></div>
            <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>Lot No.</th><th>QC name</th><th>น้ำยา</th><th>เปิดใช้</th><th>หมดอายุ</th><th>เหลือ</th><th>สถานะ</th><th>ค่าเป้าหมาย</th><th></th></tr></thead><tbody>
            ${lotRows}
            </tbody></table></div></section>
          <section class="table-card"><div class="section-heading"><div><h3>ค่าตั้งค่าทั่วไป</h3><span>ชื่อหน่วยงานและการเตือน lot ใกล้หมดอายุ</span></div></div>
            <div class="kv-form">
              ${field('ชื่อหน่วยงาน', input('org_name', kvCache.org_name || '', 'text', canWrite ? '' : 'disabled'))}
              ${field('เตือน lot ใกล้หมดอายุ (วัน)', input('lot_expiry_warning_days', kvCache.lot_expiry_warning_days ?? 30, 'number', `min="0" max="365" ${canWrite ? '' : 'disabled'}`))}
              ${canWrite ? '<button class="primary-button" type="button" id="saveKv">บันทึกค่าตั้งค่า</button>' : ''}
            </div></section>
        </div>`;

      if (canWrite) {
        container.querySelector('#addMaterialBtn')?.addEventListener('click', () => openMaterialForm());
        container.querySelector('#addLotBtn')?.addEventListener('click', () => openLotForm());
        const saveKvBtn = container.querySelector('#saveKv');
        saveKvBtn?.addEventListener('click', async () => {
          const orgName = (container.querySelector('[name="org_name"]')?.value || '').trim();
          const warnDaysRaw = container.querySelector('[name="lot_expiry_warning_days"]')?.value ?? '';
          const warnDays = Number(warnDaysRaw);
          if (warnDaysRaw === '' || !Number.isFinite(warnDays) || warnDays < 0) {
            toast('กรุณาระบุจำนวนวันเตือนเป็นตัวเลขตั้งแต่ 0 ขึ้นไป', true);
            return;
          }
          const originalText = saveKvBtn.textContent;
          saveKvBtn.disabled = true;
          saveKvBtn.textContent = 'กำลังบันทึก...';
          try {
            await api('/api/settings/kv', {
              method: 'PUT',
              body: { items: { org_name: orgName, lot_expiry_warning_days: String(Math.floor(warnDays)) } }
            });
            toast('บันทึกค่าตั้งค่าแล้ว');
            renderMaterials();
          } catch (error) {
            toast(error.message || 'บันทึกค่าตั้งค่าไม่สำเร็จ', true);
            saveKvBtn.disabled = false;
            saveKvBtn.textContent = originalText;
          }
        });
        container.querySelectorAll('[data-targets]').forEach((button) => {
          button.addEventListener('click', () => {
            openTargetsForm(button.dataset.targets, button);
          });
        });
        container.querySelectorAll('[data-edit-lot]').forEach((button) => {
          button.addEventListener('click', () => {
            const lot = lotsCache.find((l) => String(l.id) === button.dataset.editLot);
            if (lot) openLotForm(lot);
          });
        });
      }
    } catch (error) {
      if (seq !== renderSeq.materials || error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูลน้ำยาควบคุมไม่สำเร็จ', true);
      renderErrorCard(container, 'น้ำยาควบคุม / Lot', error.message, () => renderMaterials());
    }
  }

  function openMaterialForm(material) {
    openFormModal({
      title: material ? 'แก้ไขน้ำยาควบคุม' : 'เพิ่มน้ำยาควบคุม',
      bodyHtml: `<div class="form-grid">
        ${field('ชื่อน้ำยา *', input('name', material?.name, 'text', 'required'))}
        ${field('ผู้ผลิต', input('manufacturer', material?.manufacturer))}
        ${field('Cat. No.', input('cat_no', material?.cat_no))}
        ${field('Matrix', input('matrix', material?.matrix))}
        ${material ? field('สถานะ', select('is_active', [[1, 'ใช้งาน'], [0, 'ปิด']], material.is_active)) : ''}
      </div>`,
      save: async () => {
        const name = (formModalBody.querySelector('[name="name"]')?.value || '').trim();
        if (!name) throw new Error('กรุณาระบุชื่อน้ำยาควบคุม');
        const data = {
          name,
          manufacturer: (formModalBody.querySelector('[name="manufacturer"]')?.value || '').trim(),
          cat_no: (formModalBody.querySelector('[name="cat_no"]')?.value || '').trim(),
          matrix: (formModalBody.querySelector('[name="matrix"]')?.value || '').trim()
        };
        if (material) {
          data.is_active = Number(formModalBody.querySelector('[name="is_active"]')?.value ?? 1);
          await api(`/api/settings/materials/${material.id}`, { method: 'PUT', body: data });
        } else {
          await api('/api/settings/materials', { method: 'POST', body: data });
        }
        toast('บันทึกน้ำยาควบคุมแล้ว');
        renderMaterials();
        window.AppUI?.refreshOptions?.();
      }
    });
  }

  function openLotForm(lot) {
    const materialOptions = materialsCache.map((m) => [m.id, m.name]);
    if (!lot && !materialOptions.length) {
      toast('กรุณาเพิ่มน้ำยาควบคุมก่อนเพิ่ม Lot', true);
      return;
    }
    const copyLotOptions = [['', '— ไม่คัดลอก —'], ...lotsCache.filter((l) => Number(l.target_count || 0) > 0).map((l) => [l.id, `${l.lot_number} (${l.material_name || l.qc_name || 'Lot เดิม'})`])];
    openFormModal({
      title: lot ? `แก้ไข Lot ${lot.lot_number}` : 'เพิ่ม Lot น้ำยาควบคุม',
      bodyHtml: `<div class="form-grid">
        ${field('เลข Lot *', input('lot_number', lot?.lot_number, 'text', lot ? 'disabled' : 'required'))}
        ${field('น้ำยาควบคุม *', select('control_material_id', materialOptions, lot?.control_material_id))}
        ${field('QC name', input('qc_name', lot?.qc_name))}
        ${field('วันเปิดใช้', input('opened_date', lot?.opened_date, 'date'))}
        ${field('วันหมดอายุ', input('expiry_date', lot?.expiry_date, 'date'))}
        ${field('สถานะ', select('status', ['active', 'expired', 'retired'], lot?.status || 'active'))}
        ${!lot && copyLotOptions.length > 1 ? field('คัดลอกค่าเป้าหมายเริ่มต้นจาก Lot เดิม (แก้ Mean ตามใบ Insert ภายหลัง)', select('copy_from_lot_id', copyLotOptions, '')) : ''}
      </div>`,
      save: async () => {
        const controlMaterialId = formModalBody.querySelector('[name="control_material_id"]')?.value;
        const lotNumber = (formModalBody.querySelector('[name="lot_number"]')?.value || '').trim();
        if (!lot && !lotNumber) throw new Error('กรุณาระบุเลข Lot');
        if (!controlMaterialId) throw new Error('กรุณาเลือกน้ำยาควบคุม');
        const data = {
          control_material_id: controlMaterialId,
          qc_name: (formModalBody.querySelector('[name="qc_name"]')?.value || '').trim(),
          opened_date: formModalBody.querySelector('[name="opened_date"]')?.value || null,
          expiry_date: formModalBody.querySelector('[name="expiry_date"]')?.value || null,
          status: formModalBody.querySelector('[name="status"]')?.value
        };
        if (lot) {
          await api(`/api/settings/lots/${lot.id}`, { method: 'PUT', body: data });
          toast('บันทึก Lot แล้ว');
        } else {
          data.lot_number = lotNumber;
          const copyFrom = formModalBody.querySelector('[name="copy_from_lot_id"]')?.value;
          if (copyFrom) data.copy_from_lot_id = Number(copyFrom);
          const res = await api('/api/settings/lots', { method: 'POST', body: data });
          const copied = Number(res.data?.copied || 0);
          toast(copied > 0 ? `บันทึก Lot แล้ว (คัดลอกค่าเป้าหมาย ${copied} รายการ — กรุณาตรวจแก้ Mean ตามใบ Insert)` : 'บันทึก Lot แล้ว');
        }
        renderMaterials();
        window.AppUI?.refreshOptions?.();
      }
    });
  }

  async function openTargetsForm(lotId, triggerBtn) {
    const lot = lotsCache.find((l) => String(l.id) === String(lotId));
    const originalText = triggerBtn?.textContent;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'กำลังโหลด...';
    }
    try {
      const [targets, tests] = await Promise.all([
        api(`/api/settings/lots/${encodeURIComponent(lotId)}/targets`),
        api('/api/settings/analytes')
      ]);
      const analytes = (tests.data || []).filter((a) => a.is_active !== 0);
      if (!analytes.length) {
        toast('ไม่พบรายการ Test สำหรับกำหนดค่าเป้าหมาย', true);
        return;
      }
      const targetMap = new Map((targets.data || []).map((t) => [`${t.level}:${t.analyte_id}`, t]));
      const roundDec = (v, d) => {
        if (!Number.isFinite(v)) return '';
        const f = 10 ** d;
        return String(Math.round(v * f) / f);
      };
      const otherLots = lotsCache
        .filter((l) => String(l.id) !== String(lotId) && Number(l.target_count || 0) > 0)
        .sort((a, b) => Number(b.control_material_id === lot?.control_material_id) - Number(a.control_material_id === lot?.control_material_id));
      const defaultSource = (targets.data || []).some((t) => t.source === 'user') ? 'user' : 'quoted';

      const rows = analytes.map((analyte) => {
        const dec = Number(analyte.decimals ?? 2);
        return `
        <tr data-analyte-id="${escapeHtml(analyte.id)}" data-decimals="${escapeHtml(dec)}">
          <td><b>${escapeHtml(analyte.code)}</b><br><small>${escapeHtml(analyte.display_name || '')}</small></td>
          ${[1, 2, 3].map((level) => {
            const target = targetMap.get(`${level}:${analyte.id}`);
            const meanVal = target?.target_mean ?? '';
            const sdVal = target?.target_sd ?? '';
            const lowVal = target?.low_limit ?? (meanVal !== '' && sdVal !== '' && Number(sdVal) > 0 ? roundDec(Number(meanVal) - 2 * Number(sdVal), dec) : '');
            const highVal = target?.high_limit ?? (meanVal !== '' && sdVal !== '' && Number(sdVal) > 0 ? roundDec(Number(meanVal) + 2 * Number(sdVal), dec) : '');
            return `<td data-cell="${level}_${analyte.id}">
              <div class="target-mode-sd">
                ${input(`mean_${level}_${analyte.id}`, meanVal, 'number', 'step="any" style="width:92px" placeholder="Mean" title="Target Mean"')}
                <br>
                ${input(`sd_${level}_${analyte.id}`, sdVal, 'number', 'step="any" min="0" style="width:92px" placeholder="SD" title="Target SD"')}
              </div>
              <div class="target-mode-range hidden">
                ${input(`low_${level}_${analyte.id}`, lowVal, 'number', 'step="any" style="width:92px" placeholder="Low" title="Low limit (-2SD)"')}
                <br>
                ${input(`high_${level}_${analyte.id}`, highVal, 'number', 'step="any" style="width:92px" placeholder="High" title="High limit (+2SD)"')}
                <div class="target-calc-hint" data-hint="${level}_${analyte.id}">${meanVal !== '' ? `${escapeHtml(meanVal)} ± ${escapeHtml(sdVal || 0)}` : '—'}</div>
              </div>
            </td>`;
          }).join('')}
          <td>${escapeHtml(analyte.uom || '—')}</td>
        </tr>`;
      }).join('');

      const copyOptionsHtml = otherLots.length
        ? otherLots.map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.lot_number)}${l.control_material_id === lot?.control_material_id ? ' ★ น้ำยาเดียวกัน' : ` (${escapeHtml(l.material_name || '')})`}</option>`).join('')
        : '<option value="">— ไม่มี Lot อื่นที่มีค่าเป้าหมาย —</option>';

      const toolbarHtml = `
        <div class="targets-toolbar">
          <div class="targets-toolbar-group">
            <label class="targets-toolbar-label">คัดลอกจาก Lot เดิม (CLSI C24)</label>
            <div class="targets-toolbar-row">
              <select id="copySourceLot" ${otherLots.length ? '' : 'disabled'}>${copyOptionsHtml}</select>
              <button type="button" class="secondary-button btn-sm" id="copySdOnlyBtn" ${otherLots.length ? '' : 'disabled'} title="คงค่า Mean ไว้ และคัดลอกเฉพาะ Historical SD ของแล็บ">คัดลอกเฉพาะ SD</button>
              <button type="button" class="secondary-button btn-sm" id="copyAllTargetsBtn" ${otherLots.length ? '' : 'disabled'} title="คัดลอกทั้ง Mean และ SD เป็นค่าตั้งต้น">คัดลอก Mean + SD</button>
            </div>
          </div>
          <div class="targets-toolbar-group">
            <label class="targets-toolbar-label">โหมดกรอกค่า &amp; แหล่งที่มา</label>
            <div class="targets-toolbar-row">
              <div class="segmented-toggle" role="group" aria-label="Input mode">
                <button type="button" class="seg-btn active" data-input-mode="sd">Mean / SD</button>
                <button type="button" class="seg-btn" data-input-mode="range">Low – High (±2SD)</button>
              </div>
              <select id="targetSourceSelect" title="แหล่งที่มาของค่าเป้าหมาย">
                <option value="quoted" ${defaultSource === 'quoted' ? 'selected' : ''}>ใบ Insert (Quoted / Provisional)</option>
                <option value="user" ${defaultSource === 'user' ? 'selected' : ''}>ค่าจริงของแล็บ (Lab-Established)</option>
              </select>
              <button type="button" class="secondary-button btn-sm" id="adoptLabStatsBtn" title="คำนวณ Mean/SD จริงจากผล QC ของ Lot นี้ (แนะนำ N ≥ 20 ตาม CLSI C24)">ใช้ค่าจริงของแล็บ (N ≥ 20)</button>
            </div>
          </div>
        </div>
        <div id="targetsNotice" class="targets-notice hidden"></div>`;

      openFormModal({
        title: `ค่าเป้าหมาย (CLSI C24) — Lot ${lot?.lot_number || lotId}`,
        kicker: 'TARGETS',
        bodyHtml: `${toolbarHtml}<div class="mini-table-wrap"><table class="mini-table targets-table"><thead><tr><th>Test</th><th data-col-head="1">L1 mean / SD</th><th data-col-head="2">L2 mean / SD</th><th data-col-head="3">L3 mean / SD</th><th>UOM</th></tr></thead><tbody>${rows}</tbody></table></div>`,
        save: async () => {
          const source = formModalBody.querySelector('#targetSourceSelect')?.value || 'user';
          const out = [];
          for (const analyte of analytes) {
            for (const level of [1, 2, 3]) {
              const meanRaw = formModalBody.querySelector(`[name="mean_${level}_${analyte.id}"]`)?.value ?? '';
              const sdRaw = formModalBody.querySelector(`[name="sd_${level}_${analyte.id}"]`)?.value ?? '';
              const lowRaw = formModalBody.querySelector(`[name="low_${level}_${analyte.id}"]`)?.value ?? '';
              const highRaw = formModalBody.querySelector(`[name="high_${level}_${analyte.id}"]`)?.value ?? '';
              if (meanRaw === '') continue;
              const meanNum = Number(meanRaw);
              const sdNum = sdRaw === '' ? 0 : Number(sdRaw);
              if (!Number.isFinite(meanNum)) {
                throw new Error(`ค่า Mean ของ ${analyte.code} Level ${level} ไม่ถูกต้อง`);
              }
              if (!Number.isFinite(sdNum) || sdNum < 0) {
                throw new Error(`ค่า SD ของ ${analyte.code} Level ${level} ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป`);
              }
              const lowNum = lowRaw !== '' && Number.isFinite(Number(lowRaw)) ? Number(lowRaw) : null;
              const highNum = highRaw !== '' && Number.isFinite(Number(highRaw)) ? Number(highRaw) : null;
              out.push({
                level, analyte_id: analyte.id, target_mean: meanNum, target_sd: sdNum,
                range_mode: 'sd', low_limit: lowNum, high_limit: highNum, source
              });
            }
          }
          if (!out.length) {
            throw new Error('กรุณากรอกค่า Mean อย่างน้อย 1 รายการ');
          }
          await api(`/api/settings/lots/${encodeURIComponent(lotId)}/targets`, { method: 'PUT', body: { targets: out } });
          toast(`บันทึกค่าเป้าหมายแล้ว (${out.length} รายการ)`);
          renderMaterials();
        }
      });

      // ผูก event ของเครื่องมือใน modal (หลังเปิด modal)
      const noticeEl = formModalBody.querySelector('#targetsNotice');
      const showNotice = (msg, isWarn = false) => {
        if (!noticeEl) return;
        noticeEl.textContent = msg;
        noticeEl.className = `targets-notice ${isWarn ? 'warn' : 'info'}`;
      };

      const syncRangeFromMeanSd = (level, analyteId, dec) => {
        const meanEl = formModalBody.querySelector(`[name="mean_${level}_${analyteId}"]`);
        const sdEl = formModalBody.querySelector(`[name="sd_${level}_${analyteId}"]`);
        const lowEl = formModalBody.querySelector(`[name="low_${level}_${analyteId}"]`);
        const highEl = formModalBody.querySelector(`[name="high_${level}_${analyteId}"]`);
        const hintEl = formModalBody.querySelector(`[data-hint="${level}_${analyteId}"]`);
        if (!meanEl || !sdEl || !lowEl || !highEl) return;
        const m = Number(meanEl.value);
        const s = Number(sdEl.value);
        if (meanEl.value !== '' && Number.isFinite(m) && sdEl.value !== '' && Number.isFinite(s) && s > 0) {
          lowEl.value = roundDec(m - 2 * s, dec);
          highEl.value = roundDec(m + 2 * s, dec);
          if (hintEl) hintEl.textContent = `${meanEl.value} ± ${sdEl.value}`;
        } else if (hintEl) {
          hintEl.textContent = meanEl.value !== '' ? `${meanEl.value} ± ${sdEl.value || 0}` : '—';
        }
      };

      const syncMeanSdFromRange = (level, analyteId, dec) => {
        const meanEl = formModalBody.querySelector(`[name="mean_${level}_${analyteId}"]`);
        const sdEl = formModalBody.querySelector(`[name="sd_${level}_${analyteId}"]`);
        const lowEl = formModalBody.querySelector(`[name="low_${level}_${analyteId}"]`);
        const highEl = formModalBody.querySelector(`[name="high_${level}_${analyteId}"]`);
        const hintEl = formModalBody.querySelector(`[data-hint="${level}_${analyteId}"]`);
        if (!meanEl || !sdEl || !lowEl || !highEl) return;
        const low = Number(lowEl.value);
        const high = Number(highEl.value);
        if (lowEl.value !== '' && highEl.value !== '' && Number.isFinite(low) && Number.isFinite(high) && high > low) {
          const m = (low + high) / 2;
          const s = (high - low) / 4;
          meanEl.value = roundDec(m, dec);
          sdEl.value = roundDec(s, dec + 1);
          if (hintEl) hintEl.textContent = `Mean ${meanEl.value} / SD ${sdEl.value}`;
        } else if (hintEl) {
          hintEl.textContent = lowEl.value !== '' && highEl.value !== '' && high <= low ? 'High ต้อง > Low' : '—';
        }
      };

      // ผูก auto-sync สำหรับทุก cell
      analytes.forEach((analyte) => {
        const dec = Number(analyte.decimals ?? 2);
        [1, 2, 3].forEach((level) => {
          const meanEl = formModalBody.querySelector(`[name="mean_${level}_${analyte.id}"]`);
          const sdEl = formModalBody.querySelector(`[name="sd_${level}_${analyte.id}"]`);
          const lowEl = formModalBody.querySelector(`[name="low_${level}_${analyte.id}"]`);
          const highEl = formModalBody.querySelector(`[name="high_${level}_${analyte.id}"]`);
          meanEl?.addEventListener('input', () => syncRangeFromMeanSd(level, analyte.id, dec));
          sdEl?.addEventListener('input', () => syncRangeFromMeanSd(level, analyte.id, dec));
          lowEl?.addEventListener('input', () => syncMeanSdFromRange(level, analyte.id, dec));
          highEl?.addEventListener('input', () => syncMeanSdFromRange(level, analyte.id, dec));
        });
      });

      // สลับโหมด Mean/SD ↔ Low–High
      formModalBody.querySelectorAll('[data-input-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.inputMode;
          formModalBody.querySelectorAll('[data-input-mode]').forEach((b) => b.classList.toggle('active', b === btn));
          formModalBody.querySelectorAll('.target-mode-sd').forEach((el) => el.classList.toggle('hidden', mode === 'range'));
          formModalBody.querySelectorAll('.target-mode-range').forEach((el) => el.classList.toggle('hidden', mode !== 'range'));
          [1, 2, 3].forEach((lvl) => {
            const th = formModalBody.querySelector(`[data-col-head="${lvl}"]`);
            if (th) th.textContent = mode === 'range' ? `L${lvl} Low – High` : `L${lvl} mean / SD`;
          });
        });
      });

      // คัดลอกจาก Lot เดิม (เฉพาะ SD หรือ Mean + SD)
      const handleCopyFromLot = async (sdOnly) => {
        const srcLotId = formModalBody.querySelector('#copySourceLot')?.value;
        if (!srcLotId) return;
        try {
          const srcRes = await api(`/api/settings/lots/${encodeURIComponent(srcLotId)}/targets`);
          const srcTargets = srcRes.data || [];
          if (!srcTargets.length) {
            toast('Lot ต้นทางยังไม่มีค่าเป้าหมาย', true);
            return;
          }
          let count = 0;
          for (const t of srcTargets) {
            const analyte = analytes.find((a) => String(a.id) === String(t.analyte_id));
            if (!analyte) continue;
            const dec = Number(analyte.decimals ?? 2);
            const meanEl = formModalBody.querySelector(`[name="mean_${t.level}_${t.analyte_id}"]`);
            const sdEl = formModalBody.querySelector(`[name="sd_${t.level}_${t.analyte_id}"]`);
            if (!sdEl || !meanEl) continue;
            if (!sdOnly) meanEl.value = t.target_mean ?? '';
            sdEl.value = t.target_sd ?? '';
            syncRangeFromMeanSd(t.level, t.analyte_id, dec);
            count++;
          }
          const srcLot = otherLots.find((l) => String(l.id) === String(srcLotId));
          showNotice(
            sdOnly
              ? `คัดลอกเฉพาะ SD จาก Lot ${srcLot?.lot_number || srcLotId} แล้ว (${count} ช่อง) — กรุณากรอก/ตรวจเช็ก Mean ตามใบ Insert ของ Lot ใหม่แล้วกดบันทึก`
              : `คัดลอก Mean + SD จาก Lot ${srcLot?.lot_number || srcLotId} แล้ว (${count} ช่อง) — แนะนำตรวจแก้ Mean ตามใบ Insert ของ Lot ใหม่ก่อนกดบันทึก`,
            false
          );
          toast(`คัดลอกแล้ว ${count} ช่อง (อย่าลืมกดบันทึก)`);
        } catch (err) {
          toast(err.message || 'คัดลอกค่าเป้าหมายไม่สำเร็จ', true);
        }
      };
      formModalBody.querySelector('#copySdOnlyBtn')?.addEventListener('click', () => handleCopyFromLot(true));
      formModalBody.querySelector('#copyAllTargetsBtn')?.addEventListener('click', () => handleCopyFromLot(false));

      // ใช้ค่าจริงของแล็บ (Adopt Calculated Lab Mean/SD)
      formModalBody.querySelector('#adoptLabStatsBtn')?.addEventListener('click', async () => {
        const btn = formModalBody.querySelector('#adoptLabStatsBtn');
        const prev = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'กำลังคำนวณ...';
        try {
          const res = await api(`/api/settings/lots/${encodeURIComponent(lotId)}/calculated-targets`);
          const items = res.data?.items || [];
          if (!items.length) {
            showNotice(`ยังไม่มีผล QC จริงของ Lot ${lot?.lot_number || lotId} สำหรับคำนวณค่าเป้าหมายของแล็บ`, true);
            toast('ยังไม่มีผล QC จริงของ Lot นี้', true);
            return;
          }
          let applied = 0;
          let belowClsi = 0;
          for (const item of items) {
            const analyte = analytes.find((a) => String(a.id) === String(item.analyte_id));
            if (!analyte) continue;
            const dec = Number(analyte.decimals ?? 2);
            const meanEl = formModalBody.querySelector(`[name="mean_${item.level}_${item.analyte_id}"]`);
            const sdEl = formModalBody.querySelector(`[name="sd_${item.level}_${item.analyte_id}"]`);
            if (!meanEl || !sdEl || item.mean === null) continue;
            meanEl.value = item.mean;
            if (item.sd !== null && item.sd > 0) sdEl.value = item.sd;
            syncRangeFromMeanSd(item.level, item.analyte_id, dec);
            applied++;
            if (!item.meets_clsi) belowClsi++;
          }
          const srcSel = formModalBody.querySelector('#targetSourceSelect');
          if (srcSel) srcSel.value = 'user';
          showNotice(
            belowClsi > 0
              ? `นำเข้าค่าเฉลี่ยจริงของแล็บแล้ว ${applied} ช่อง (มี ${belowClsi} ช่องที่จำนวนจุด N < 20 — CLSI C24 แนะนำเก็บครบ ≥ 20 จุดก่อนตั้งเป็นค่าถาวร) อย่าลืมกดบันทึก`
              : `นำเข้าค่าเฉลี่ยจริงของแล็บครบเกณฑ์ CLSI C24 (N ≥ 20) แล้ว ${applied} ช่อง — ตรวจสอบแล้วกดบันทึกเพื่อตั้งเป็นค่าถาวร`,
            belowClsi > 0
          );
          toast(`ดึงค่าจริงของแล็บแล้ว ${applied} ช่อง`);
        } catch (err) {
          toast(err.message || 'คำนวณค่าจริงของแล็บไม่สำเร็จ', true);
        } finally {
          if (btn && document.contains(btn)) {
            btn.disabled = false;
            btn.textContent = prev;
          }
        }
      });
    } catch (error) {
      toast(error.message || 'โหลดค่าเป้าหมายไม่สำเร็จ', true);
    } finally {
      if (triggerBtn && document.contains(triggerBtn)) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = originalText || 'ค่าเป้าหมาย';
      }
    }
  }

  // ================= Tests & เกณฑ์ =================
  let analytesCache = [];
  const RULES = [
    ['r12s', '1-2s (warning)'], ['r13s', '1-3s'], ['r22s', '2-2s'], ['r4s', 'R-4s'], ['r41s', '4-1s'], ['r10x', '10x']
  ];

  async function renderAnalytes() {
    const seq = ++renderSeq.analytes;
    const container = $('#analytesContent');
    if (!container) return;
    if (!analytesCache.length) {
      renderLoadingCard(container, 'Tests & เกณฑ์การประเมิน');
    }
    try {
      const result = await api('/api/settings/analytes');
      if (seq !== renderSeq.analytes) return;
      analytesCache = result.data || [];

      const rows = analytesCache.length
        ? analytesCache.map((analyte) => `<tr>
            <td><b>${escapeHtml(analyte.code)}</b></td>
            <td>${escapeHtml(analyte.display_name || '—')}</td>
            <td>${escapeHtml(analyte.uom || '—')}</td>
            <td>${escapeHtml(analyte.decimals ?? 2)}</td>
            <td>${escapeHtml(analyte.source_code || '—')}</td>
            <td>${analyte.tea_value === null || analyte.tea_value === undefined
              ? '—'
              : `${escapeHtml(fmt(analyte.tea_value, 4))}${analyte.tea_unit === 'pct' ? '%' : ''} <small>(${escapeHtml(analyte.tea_mode || '')})</small>`}</td>
            <td class="note-cell">${escapeHtml(analyte.tea_note || '—')}</td>
            <td>${Object.entries(analyte.westgard || {}).filter(([, on]) => on).map(([key]) => `<span class="rule-flag rule-flag-ok">${escapeHtml(key.replace(/^r/, ''))}</span>`).join(' ') || '<span class="text-muted">—</span>'}</td>
            <td>${analyte.is_active ? '<span class="status-badge status-pass">ใช้งาน</span>' : '<span class="status-badge status-review">ปิด</span>'}</td>
            <td class="table-actions">${canWrite ? `<button class="text-button" type="button" data-edit="${escapeHtml(analyte.id)}">แก้ไข</button>` : '—'}</td>
          </tr>`).join('')
        : '<tr><td colspan="10" class="text-muted">ยังไม่มีรายการ Test</td></tr>';

      container.innerHTML = `
        <section class="table-card"><div class="section-heading"><div><h3>Tests &amp; เกณฑ์การประเมิน</h3><span>หน่วย, รหัสฝั่ง source (labcode), เกณฑ์ TEa และ Westgard rules ต่อ test</span></div>
          ${canWrite ? '<button class="secondary-button" type="button" id="addAnalyteBtn">+ เพิ่ม test</button>' : ''}</div>
        <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>Test</th><th>ชื่อ</th><th>หน่วย</th><th>ทศนิยม</th><th>Source code</th><th>TEa</th><th>TEa note</th><th>Westgard</th><th>สถานะ</th><th></th></tr></thead><tbody>
        ${rows}
        </tbody></table></div></section>`;

      if (canWrite) {
        container.querySelector('#addAnalyteBtn')?.addEventListener('click', () => openAnalyteForm());
        container.querySelectorAll('[data-edit]').forEach((button) => {
          button.addEventListener('click', () => {
            const analyte = analytesCache.find((a) => String(a.id) === button.dataset.edit);
            if (analyte) openAnalyteForm(analyte);
          });
        });
      }
    } catch (error) {
      if (seq !== renderSeq.analytes || error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูล Tests ไม่สำเร็จ', true);
      renderErrorCard(container, 'Tests & เกณฑ์การประเมิน', error.message, () => renderAnalytes());
    }
  }

  function openAnalyteForm(analyte) {
    const westgard = analyte?.westgard || {};
    openFormModal({
      title: analyte ? `แก้ไขเกณฑ์: ${analyte.code}` : 'เพิ่ม test',
      kicker: 'TESTS & CRITERIA',
      bodyHtml: `<div class="form-grid">
        ${field('รหัส test *', input('code', analyte?.code, 'text', analyte ? 'disabled' : 'required'))}
        ${field('ชื่อแสดง', input('display_name', analyte?.display_name))}
        ${field('หน่วย (UOM)', input('uom', analyte?.uom))}
        ${field('ทศนิยม', input('decimals', analyte?.decimals ?? 2, 'number', 'min="0" max="4"'))}
        ${field('Source code (labcode ฝั่ง HI)', input('source_code', analyte?.source_code))}
        ${field('โหมด TEa', select('tea_mode', [['clia2024', 'CLIA 2024'], ['ricos2020', 'Ricos 2020'], ['custom', 'กำหนดเอง'], ['none', 'ไม่ใช้']], analyte?.tea_mode || 'custom'))}
        ${field('ค่า TEa', input('tea_value', analyte?.tea_value ?? '', 'number', 'step="any" min="0"'))}
        ${field('หน่วย TEa', select('tea_unit', [['abs', 'สัมบูรณ์ (ค่าจริง)'], ['pct', '% ของค่าเป้าหมาย']], analyte?.tea_unit || 'abs'))}
        ${field('TEa note', input('tea_note', analyte?.tea_note))}
        ${field('สถานะ', select('is_active', [[1, 'ใช้งาน'], [0, 'ปิด']], analyte?.is_active ?? 1))}
      </div>
      <div class="westgard-editor"><b>Westgard rules (เปิด/ปิด)</b>
        <div class="westgard-chips">${RULES.map(([key, label]) => `<label><input type="checkbox" name="${escapeHtml(key)}" ${westgard[key] ? 'checked' : ''} /> ${escapeHtml(label)}</label>`).join('')}</div>
      </div>`,
      save: async () => {
        const code = (formModalBody.querySelector('[name="code"]')?.value || '').trim();
        if (!analyte && !code) throw new Error('กรุณาระบุรหัส test');
        const decimals = Number(formModalBody.querySelector('[name="decimals"]')?.value ?? 2);
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
          throw new Error('จำนวนทศนิยมต้องอยู่ระหว่าง 0 ถึง 4');
        }
        const teaRaw = formModalBody.querySelector('[name="tea_value"]')?.value ?? '';
        const teaVal = teaRaw === '' ? null : Number(teaRaw);
        if (teaVal !== null && (!Number.isFinite(teaVal) || teaVal < 0)) {
          throw new Error('ค่า TEa ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
        }

        const westgardData = {};
        RULES.forEach(([key]) => {
          westgardData[key] = formModalBody.querySelector(`[name="${key}"]`)?.checked ? 1 : 0;
        });
        const data = {
          display_name: (formModalBody.querySelector('[name="display_name"]')?.value || '').trim(),
          uom: (formModalBody.querySelector('[name="uom"]')?.value || '').trim(),
          decimals,
          source_code: (formModalBody.querySelector('[name="source_code"]')?.value || '').trim(),
          is_active: Number(formModalBody.querySelector('[name="is_active"]')?.value ?? 1),
          tea_mode: formModalBody.querySelector('[name="tea_mode"]')?.value,
          tea_value: teaVal,
          tea_unit: formModalBody.querySelector('[name="tea_unit"]')?.value,
          tea_note: (formModalBody.querySelector('[name="tea_note"]')?.value || '').trim(),
          westgard: westgardData
        };
        if (analyte) {
          await api(`/api/settings/analytes/${analyte.id}`, { method: 'PUT', body: data });
        } else {
          data.code = code;
          await api('/api/settings/analytes', { method: 'POST', body: data });
        }
        toast('บันทึกเกณฑ์แล้ว');
        renderAnalytes();
        window.AppUI?.refreshOptions?.();
      }
    });
  }

  // ================= แหล่งข้อมูล =================
  let sourcesCache = [];

  async function renderSources() {
    const seq = ++renderSeq.sources;
    const container = $('#sourcesContent');
    if (!container) return;
    if (!isAdmin) {
      container.innerHTML = '<section class="table-card"><div class="section-heading"><div><h3>แหล่งข้อมูล (Source DB)</h3><span>เฉพาะผู้ดูแลระบบเท่านั้น</span></div></div><p class="text-muted">บัญชีของคุณไม่มีสิทธิ์จัดการแหล่งข้อมูล</p></section>';
      return;
    }
    if (!sourcesCache.length) {
      renderLoadingCard(container, 'แหล่งข้อมูล (Source DB)');
    }
    try {
      const [sources, kv] = await Promise.all([
        api('/api/settings/sources'),
        api('/api/settings/kv').catch(() => ({ data: {} }))
      ]);
      if (seq !== renderSeq.sources) return;
      sourcesCache = sources.data || [];
      kvCache = kv.data || {};
      const isLiveLabdb = sourcesCache.some((source) => source.source_mode === 'labdb');
      const minioEndpoint = kvCache.minio_endpoint || 'http://192.168.8.5:9000';
      const minioBucket = kvCache.minio_bucket || 'ptimage';
      const minioExt = kvCache.minio_ext || 'jpg';
      const minioEnabled = kvCache.minio_enabled !== '0' ? '1' : '0';

      const rows = sourcesCache.length
        ? sourcesCache.map((source) => `<tr>
            <td><b>${escapeHtml(source.name)}</b></td>
            <td>${escapeHtml(source.db_host)}:${escapeHtml(source.db_port)}</td>
            <td>${escapeHtml(source.db_name)}</td>
            <td>${escapeHtml(source.table_name)}</td>
            <td>${escapeHtml(source.db_user)}</td>
            <td>${source.read_only ? 'อ่านสดจากต้นทาง' : escapeHtml(source.last_sync_at || 'ยังไม่เคยซิงค์')}</td>
            <td>${source.read_only
              ? '<span class="status-badge status-pass">LIVE · READ-ONLY</span>'
              : (source.is_active ? '<span class="status-badge status-pass">เปิดใช้</span>' : '<span class="status-badge status-review">ปิด</span>')}</td>
            <td class="table-actions">
              ${source.read_only
                ? '<span class="text-muted">ใช้ view จริงโดยตรง</span>'
                : `<button class="text-button" type="button" data-test="${escapeHtml(source.id)}">ทดสอบเชื่อมต่อ</button>
                  ${canWrite ? `<button class="text-button" type="button" data-sync="${escapeHtml(source.id)}">ซิงค์ตอนนี้</button>` : ''}
                  ${isAdmin ? `<button class="text-button" type="button" data-edit="${escapeHtml(source.id)}">แก้ไข</button><button class="text-button" type="button" data-logs="${escapeHtml(source.id)}">ดู log</button>` : ''}`}
            </td>
          </tr>`).join('')
        : '<tr><td colspan="8" class="text-muted">ยังไม่มีแหล่งข้อมูลที่ตั้งค่าไว้</td></tr>';

      container.innerHTML = `
        <section class="table-card"><div class="section-heading"><div><h3>แหล่งข้อมูล (Source DB)</h3><span>${isLiveLabdb
          ? 'กำลังอ่านข้อมูลจริงจาก MariaDB labdb ผ่าน read-only views — ไม่เขียนหรือแก้ไขข้อมูลต้นทาง'
          : 'เชื่อม MariaDB ต้นทาง (โครงสร้างคอลัมน์แบบ hi.labresult)'}</span></div>
          ${isAdmin && !isLiveLabdb ? '<button class="secondary-button" type="button" id="addSourceBtn">+ เพิ่มแหล่งข้อมูล</button>' : ''}</div>
        <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>ชื่อ</th><th>Host</th><th>DB</th><th>ตาราง</th><th>User</th><th>Sync ล่าสุด</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>
        ${rows}
        </tbody></table></div></section>
        <section class="table-card" style="margin-top:16px;">
          <div class="section-heading">
            <div>
              <h3>ตั้งค่า MinIO (รูปผู้ป่วย)</h3>
              <span>กำหนด URL และ Bucket ของ MinIO สำหรับแสดงรูปผู้ป่วยในหน้าจัดการรับผล Lab (รูปแบบ <code>{Endpoint}/{Bucket}/{CID}.{ext}</code>)</span>
            </div>
          </div>
          <div class="form-grid" style="margin-bottom:12px;">
            <label class="form-field"><span>MinIO Endpoint URL *</span><input type="text" id="minioEndpointInput" value="${escapeHtml(minioEndpoint)}" placeholder="http://192.168.8.5:9000" /></label>
            <label class="form-field"><span>Bucket Name *</span><input type="text" id="minioBucketInput" value="${escapeHtml(minioBucket)}" placeholder="ptimage" /></label>
            <label class="form-field"><span>นามสกุลไฟล์รูป</span>
              <select id="minioExtInput">
                <option value="jpg" ${minioExt === 'jpg' ? 'selected' : ''}>jpg</option>
                <option value="jpeg" ${minioExt === 'jpeg' ? 'selected' : ''}>jpeg</option>
                <option value="png" ${minioExt === 'png' ? 'selected' : ''}>png</option>
                <option value="webp" ${minioExt === 'webp' ? 'selected' : ''}>webp</option>
              </select>
            </label>
            <label class="form-field"><span>สถานะการใช้งาน</span>
              <select id="minioEnabledInput">
                <option value="1" ${minioEnabled === '1' ? 'selected' : ''}>เปิดใช้งานแสดงรูปผู้ป่วย</option>
                <option value="0" ${minioEnabled === '0' ? 'selected' : ''}>ปิดใช้งาน</option>
              </select>
            </label>
            <label class="form-field"><span>เลขบัตรประชาชน (CID) สำหรับทดสอบ</span><input type="text" id="minioSampleCidInput" placeholder="เช่น 1341500098120" /></label>
            <div class="form-field"><span>ตัวอย่าง URL</span><div id="minioPreviewUrl" class="text-muted" style="padding:8px 0;font-size:12.5px;word-break:break-all;"></div></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="secondary-button" type="button" id="testMinioBtn">ทดสอบเชื่อมต่อ MinIO</button>
            <button class="primary-button" type="button" id="saveMinioBtn">บันทึกตั้งค่า MinIO</button>
          </div>
        </section>
        <section class="table-card hidden" id="logsCard"><div class="section-heading"><div><h3>Ingest logs</h3><span>ผลการซิงค์ 20 ครั้งล่าสุด</span></div></div>
          <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>เวลาเริ่ม</th><th>เวลาจบ</th><th>สถานะ</th><th>ดึง</th><th>เพิ่ม</th><th>ข้าม</th><th>ข้อความ</th></tr></thead><tbody id="logsBody"></tbody></table></div></section>`;

      container.querySelector('#addSourceBtn')?.addEventListener('click', () => openSourceForm());

      const updateMinioPreview = () => {
        const ep = (container.querySelector('#minioEndpointInput')?.value || '').trim().replace(/\/+$/, '');
        const bk = (container.querySelector('#minioBucketInput')?.value || '').trim().replace(/^\/+|\/+$/g, '');
        const ext = (container.querySelector('#minioExtInput')?.value || 'jpg').trim();
        const cid = (container.querySelector('#minioSampleCidInput')?.value || '').trim() || '1341500098120';
        const preview = container.querySelector('#minioPreviewUrl');
        if (preview) preview.textContent = ep && bk ? `${ep}/${bk}/${cid}.${ext}` : '—';
      };
      ['#minioEndpointInput', '#minioBucketInput', '#minioExtInput', '#minioSampleCidInput'].forEach((sel) => {
        container.querySelector(sel)?.addEventListener('input', updateMinioPreview);
        container.querySelector(sel)?.addEventListener('change', updateMinioPreview);
      });
      updateMinioPreview();

      container.querySelector('#testMinioBtn')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'กำลังทดสอบ...';
        try {
          const result = await api('/api/settings/minio/test', {
            method: 'POST',
            body: {
              endpoint: container.querySelector('#minioEndpointInput')?.value || '',
              bucket: container.querySelector('#minioBucketInput')?.value || '',
              ext: container.querySelector('#minioExtInput')?.value || 'jpg',
              sample_cid: container.querySelector('#minioSampleCidInput')?.value || ''
            }
          });
          if (result.data?.reachable) {
            toast(`เชื่อมต่อ MinIO สำเร็จ (HTTP ${result.data.status}) — ${result.data.url}`);
          } else {
            const detail = result.data?.error || `HTTP ${result.data?.status}`;
            toast(`เชื่อมต่อ MinIO ไม่สำเร็จ (${detail})`, true);
          }
        } catch (error) {
          toast(error.message || 'ทดสอบเชื่อมต่อ MinIO ไม่สำเร็จ', true);
        } finally {
          if (document.contains(btn)) {
            btn.disabled = false;
            btn.textContent = originalText;
          }
        }
      });

      container.querySelector('#saveMinioBtn')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const endpoint = (container.querySelector('#minioEndpointInput')?.value || '').trim().replace(/\/+$/, '');
        const bucket = (container.querySelector('#minioBucketInput')?.value || '').trim().replace(/^\/+|\/+$/g, '');
        const ext = (container.querySelector('#minioExtInput')?.value || 'jpg').trim();
        const enabled = container.querySelector('#minioEnabledInput')?.value === '0' ? '0' : '1';
        if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
          toast('MinIO Endpoint ต้องขึ้นต้นด้วย http:// หรือ https://', true);
          return;
        }
        if (!bucket) {
          toast('กรุณาระบุชื่อ Bucket', true);
          return;
        }
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'กำลังบันทึก...';
        try {
          await api('/api/settings/kv', {
            method: 'PUT',
            body: {
              items: {
                minio_endpoint: endpoint,
                minio_bucket: bucket,
                minio_ext: ext,
                minio_enabled: enabled
              }
            }
          });
          toast('บันทึกตั้งค่า MinIO เรียบร้อยแล้ว');
        } catch (error) {
          toast(error.message || 'บันทึกตั้งค่า MinIO ไม่สำเร็จ', true);
        } finally {
          if (document.contains(btn)) {
            btn.disabled = false;
            btn.textContent = originalText;
          }
        }
      });

      container.querySelectorAll('[data-test]').forEach((button) => {
        button.addEventListener('click', async () => {
          const originalText = button.textContent;
          button.disabled = true;
          button.textContent = 'กำลังทดสอบ...';
          toast('กำลังทดสอบเชื่อมต่อ...');
          try {
            const result = await api(`/api/settings/sources/${encodeURIComponent(button.dataset.test)}/test`, { method: 'POST' });
            if (result.data?.connected) toast(`เชื่อมต่อสำเร็จ — ตาราง ${result.data.table} มี ${result.data.total} แถว`);
            else toast(`เชื่อมต่อไม่สำเร็จ: ${result.data?.error || 'ไม่ทราบสาเหตุ'}`, true);
          } catch (error) {
            toast(error.message || 'ทดสอบเชื่อมต่อไม่สำเร็จ', true);
          } finally {
            if (document.contains(button)) {
              button.disabled = false;
              button.textContent = originalText;
            }
          }
        });
      });

      container.querySelectorAll('[data-sync]').forEach((button) => {
        button.addEventListener('click', async () => {
          const originalText = button.textContent;
          button.disabled = true;
          button.textContent = 'กำลังซิงค์...';
          try {
            const result = await api(`/api/settings/sources/${encodeURIComponent(button.dataset.sync)}/sync`, { method: 'POST' });
            toast(result.data?.message || 'ซิงค์ข้อมูลเสร็จสิ้น');
            renderSources();
          } catch (error) {
            toast(error.message || 'ซิงค์ข้อมูลไม่สำเร็จ', true);
            if (document.contains(button)) {
              button.disabled = false;
              button.textContent = originalText;
            }
          }
        });
      });

      container.querySelectorAll('[data-edit]').forEach((button) => {
        button.addEventListener('click', () => {
          const source = sourcesCache.find((s) => String(s.id) === button.dataset.edit);
          if (source) openSourceForm(source);
        });
      });

      container.querySelectorAll('[data-logs]').forEach((button) => {
        button.addEventListener('click', async () => {
          const originalText = button.textContent;
          button.disabled = true;
          button.textContent = 'กำลังโหลด...';
          try {
            const result = await api(`/api/settings/sources/${encodeURIComponent(button.dataset.logs)}/logs`);
            const logsCard = container.querySelector('#logsCard');
            const logsBody = container.querySelector('#logsBody');
            if (logsCard) logsCard.classList.remove('hidden');
            if (logsBody) {
              const logs = result.data || [];
              logsBody.innerHTML = logs.length
                ? logs.map((log) => `<tr>
                    <td>${escapeHtml(log.started_at || '—')}</td>
                    <td>${escapeHtml(log.finished_at || '—')}</td>
                    <td><span class="status-badge ${log.status === 'success' ? 'status-pass' : log.status === 'error' ? 'status-out' : 'status-review'}">${escapeHtml(log.status || '—')}</span></td>
                    <td>${escapeHtml(log.rows_fetched ?? 0)}</td>
                    <td>${escapeHtml(log.rows_inserted ?? 0)}</td>
                    <td>${escapeHtml(log.rows_skipped ?? 0)}</td>
                    <td>${escapeHtml(log.message || '—')}</td>
                  </tr>`).join('')
                : '<tr><td colspan="7" class="text-muted">ยังไม่มี log</td></tr>';
            }
            logsCard?.scrollIntoView({ behavior: 'smooth' });
          } catch (error) {
            toast(error.message || 'โหลดประวัติการซิงค์ไม่สำเร็จ', true);
          } finally {
            if (document.contains(button)) {
              button.disabled = false;
              button.textContent = originalText;
            }
          }
        });
      });
    } catch (error) {
      if (seq !== renderSeq.sources || error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูลแหล่งข้อมูลไม่สำเร็จ', true);
      renderErrorCard(container, 'แหล่งข้อมูล (Source DB)', error.message, () => renderSources());
    }
  }

  function openSourceForm(source) {
    const mappingJson = escapeHtml(JSON.stringify(source?.column_mapping || {}, null, 2));
    openFormModal({
      title: source ? `แก้ไขแหล่งข้อมูล: ${source.name}` : 'เพิ่มแหล่งข้อมูล',
      kicker: 'DATA SOURCES',
      bodyHtml: `<div class="form-grid">
        ${field('ชื่อแหล่งข้อมูล *', input('name', source?.name, 'text', source ? 'disabled' : 'required'))}
        ${field('Host *', input('db_host', source?.db_host, 'text', 'required'))}
        ${field('Port', input('db_port', source?.db_port ?? 3306, 'number', 'min="1" max="65535"'))}
        ${field('Database name *', input('db_name', source?.db_name, 'text', 'required'))}
        ${field('User *', input('db_user', source?.db_user, 'text', 'required'))}
        ${field('Password', input('db_password', '', 'password', 'placeholder="เว้นว่าง = คงรหัสเดิม" autocomplete="new-password"'))}
        ${field('ตาราง (table name)', input('table_name', source?.table_name || 'lab_result'))}
        ${field('สถานะ', select('is_active', [[1, 'เปิดใช้'], [0, 'ปิด']], source?.is_active ?? 1))}
      </div>
      <div class="mapping-editor"><b>Column mapping (JSON)</b><small>key = ฟิลด์ปลายทาง, value = ชื่อคอลัมน์ต้นทาง — ปรับให้ตรงกับตาราง labresult ของ HI ได้ทันที</small>
        <textarea name="column_mapping" rows="9">${mappingJson}</textarea>
      </div>`,
      save: async () => {
        const name = (formModalBody.querySelector('[name="name"]')?.value || '').trim();
        const dbHost = (formModalBody.querySelector('[name="db_host"]')?.value || '').trim();
        const dbPort = Number(formModalBody.querySelector('[name="db_port"]')?.value || 3306);
        const dbName = (formModalBody.querySelector('[name="db_name"]')?.value || '').trim();
        const dbUser = (formModalBody.querySelector('[name="db_user"]')?.value || '').trim();

        if (!source && !name) throw new Error('กรุณาระบุชื่อแหล่งข้อมูล');
        if (!dbHost || !dbName || !dbUser) throw new Error('กรุณาระบุ Host, Database name และ User ให้ครบถ้วน');
        if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535) throw new Error('Port ต้องอยู่ระหว่าง 1 ถึง 65535');

        let mapping = {};
        try {
          mapping = JSON.parse(formModalBody.querySelector('[name="column_mapping"]')?.value || '{}');
          if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
            throw new Error('invalid');
          }
        } catch {
          throw new Error('column mapping JSON ไม่ถูกต้อง (ต้องเป็น JSON object)');
        }

        const data = {
          db_host: dbHost,
          db_port: dbPort,
          db_name: dbName,
          db_user: dbUser,
          db_password: formModalBody.querySelector('[name="db_password"]')?.value || '',
          table_name: (formModalBody.querySelector('[name="table_name"]')?.value || '').trim() || 'lab_result',
          is_active: Number(formModalBody.querySelector('[name="is_active"]')?.value ?? 1),
          column_mapping: mapping
        };
        if (source) {
          await api(`/api/settings/sources/${source.id}`, { method: 'PUT', body: data });
        } else {
          data.name = name;
          await api('/api/settings/sources', { method: 'POST', body: data });
        }
        toast('บันทึกแหล่งข้อมูลแล้ว');
        renderSources();
      }
    });
  }

  // ================= ผู้ใช้ =================
  async function renderUsers() {
    const seq = ++renderSeq.users;
    const container = $('#usersContent');
    if (!container) return;
    if (!isAdmin) {
      container.innerHTML = '<section class="table-card"><div class="section-heading"><div><h3>ผู้ใช้</h3><span>เฉพาะผู้ดูแลระบบเท่านั้น</span></div></div><p class="text-muted">บัญชีของคุณไม่มีสิทธิ์จัดการผู้ใช้</p></section>';
      return;
    }
    renderLoadingCard(container, 'ผู้ใช้ระบบ');
    try {
      const result = await api('/api/settings/users');
      if (seq !== renderSeq.users) return;
      const users = result.data || [];
      const roles = [['admin', 'Administrator'], ['qc_manager', 'QC Manager'], ['operator', 'Operator'], ['viewer', 'Viewer']];

      const rows = users.length
        ? users.map((user) => `<tr>
            <td><b>${escapeHtml(user.username)}</b></td>
            <td>${escapeHtml(user.display_name || '—')}</td>
            <td>${escapeHtml((roles.find((r) => r[0] === user.role) || ['', user.role])[1])}</td>
            <td>${user.is_active ? '<span class="status-badge status-pass">ใช้งาน</span>' : '<span class="status-badge status-review">ปิด</span>'}</td>
            <td>${escapeHtml(user.created_at || '—')}</td>
            <td class="table-actions"><button class="text-button" type="button" data-edit="${escapeHtml(user.id)}">แก้ไข</button></td>
          </tr>`).join('')
        : '<tr><td colspan="6" class="text-muted">ยังไม่มีผู้ใช้ในระบบ</td></tr>';

      container.innerHTML = `
        <section class="table-card"><div class="section-heading"><div><h3>ผู้ใช้ระบบ</h3><span>บทบาท: Administrator จัดการทุกอย่าง · QC Manager แก้ค่า/ซิงค์ · Operator บันทึกผลตรวจสอบ · Viewer ดูอย่างเดียว</span></div>
          <button class="secondary-button" type="button" id="addUserBtn">+ เพิ่มผู้ใช้</button></div>
        <div class="mini-table-wrap"><table class="mini-table"><thead><tr><th>Username</th><th>ชื่อแสดง</th><th>บทบาท</th><th>สถานะ</th><th>สร้างเมื่อ</th><th></th></tr></thead><tbody>
        ${rows}
        </tbody></table></div></section>`;

      container.querySelector('#addUserBtn')?.addEventListener('click', () => openUserForm(null, roles));
      container.querySelectorAll('[data-edit]').forEach((button) => {
        button.addEventListener('click', () => {
          const user = users.find((u) => String(u.id) === button.dataset.edit);
          if (user) openUserForm(user, roles);
        });
      });
    } catch (error) {
      if (seq !== renderSeq.users || error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูลผู้ใช้ไม่สำเร็จ', true);
      renderErrorCard(container, 'ผู้ใช้ระบบ', error.message, () => renderUsers());
    }
  }

  function openUserForm(user, roles) {
    openFormModal({
      title: user ? `แก้ไขผู้ใช้: ${user.username}` : 'เพิ่มผู้ใช้',
      kicker: 'USERS',
      bodyHtml: `<div class="form-grid">
        ${field('Username *', input('username', user?.username, 'text', user ? 'disabled' : 'required autocomplete="off"'))}
        ${field('ชื่อแสดง', input('display_name', user?.display_name))}
        ${field(user ? 'รหัสผ่านใหม่ (เว้นว่าง = คงเดิม)' : 'รหัสผ่าน *', input('password', '', 'password', 'autocomplete="new-password"'))}
        ${field('บทบาท', select('role', roles, user?.role || 'operator'))}
        ${field('สถานะ', select('is_active', [[1, 'ใช้งาน'], [0, 'ปิด']], user?.is_active ?? 1))}
      </div>`,
      save: async () => {
        const username = (formModalBody.querySelector('[name="username"]')?.value || '').trim();
        const password = formModalBody.querySelector('[name="password"]')?.value || '';
        if (!user && !username) throw new Error('กรุณาระบุ Username');
        if (!user && !password) throw new Error('ต้องระบุรหัสผ่าน');
        const data = {
          display_name: (formModalBody.querySelector('[name="display_name"]')?.value || '').trim(),
          role: formModalBody.querySelector('[name="role"]')?.value,
          is_active: Number(formModalBody.querySelector('[name="is_active"]')?.value ?? 1)
        };
        if (password) data.password = password;
        if (user) {
          await api(`/api/settings/users/${user.id}`, { method: 'PUT', body: data });
        } else {
          data.username = username;
          await api('/api/settings/users', { method: 'POST', body: data });
        }
        toast('บันทึกผู้ใช้แล้ว');
        renderUsers();
      }
    });
  }

  // ---------- dispatch ----------
  function render(view) {
    if (view === 'materials') renderMaterials();
    else if (view === 'analytes') renderAnalytes();
    else if (view === 'sources') renderSources();
    else if (view === 'users') renderUsers();
  }

  return { render, closeFormModal };
})();
