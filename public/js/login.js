(() => {
  const form = document.querySelector('#loginForm');
  const errorBox = document.querySelector('#loginError');
  const rememberMe = document.querySelector('#rememberMe');
  if (!form) return;

  const usernameInput = form.querySelector('#username') || form.elements.username;
  const passwordInput = form.querySelector('#password') || form.elements.password;
  const submitButton = form.querySelector('button[type="submit"]') || form.querySelector('button');
  const defaultButtonHtml = submitButton ? submitButton.innerHTML : 'เข้าสู่ระบบ <span>→</span>';

  // โหลดชื่อโรงพยาบาลจาก /api/app-info (อ่านจาก hi.setup)
  fetch('/api/app-info')
    .then((r) => r.json())
    .then((res) => {
      const name = res?.data?.hospitalName;
      if (!name) return;
      const badge = document.querySelector('#loginHospitalBadge');
      const nameEl = document.querySelector('#loginHospitalName');
      const mobileNameEl = document.querySelector('#mobileHospitalName');
      if (nameEl) nameEl.textContent = name;
      if (badge) badge.classList.remove('hidden');
      if (mobileNameEl) mobileNameEl.textContent = name;
    })
    .catch(() => {});

  function readStorage(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null');
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota/privacy-mode errors gracefully
    }
  }

  function setError(message) {
    if (errorBox) errorBox.textContent = message || '';
  }

  function setSubmitting(pending) {
    if (!submitButton) return;
    submitButton.disabled = pending;
    form.setAttribute('aria-busy', pending ? 'true' : 'false');
    if (pending) {
      submitButton.textContent = 'กำลังตรวจสอบ...';
    } else {
      submitButton.innerHTML = defaultButtonHtml;
    }
  }

  const rememberedLogin = readStorage('bloodgas_remembered_login');
  if (rememberedLogin && typeof rememberedLogin.username === 'string' && usernameInput) {
    usernameInput.value = rememberedLogin.username;
    if (rememberMe) rememberMe.checked = true;
    passwordInput?.focus();
  } else {
    usernameInput?.focus();
  }

  [usernameInput, passwordInput].forEach((el) => {
    el?.addEventListener('input', () => {
      if (errorBox?.textContent) setError('');
    });
  });

  let isSubmitting = false;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const username = (usernameInput?.value || '').trim();
    const password = passwordInput?.value || '';

    if (!username) {
      setError('กรุณากรอกชื่อผู้ใช้งาน');
      usernameInput?.focus();
      return;
    }
    if (!password) {
      setError('กรุณากรอกรหัสผ่าน');
      passwordInput?.focus();
      return;
    }

    isSubmitting = true;
    setError('');
    setSubmitting(true);

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      const result = await response.json().catch(() => null);
      if (!response.ok || !result || result.status === 'error') {
        const message = result?.message || (response.status >= 500
          ? 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง'
          : 'เข้าสู่ระบบไม่สำเร็จ กรุณาตรวจสอบชื่อผู้ใช้และรหัสผ่าน');
        throw new Error(message);
      }

      if (!result.data?.token) {
        throw new Error('ข้อมูลการเข้าสู่ระบบไม่สมบูรณ์ กรุณาลองใหม่อีกครั้ง');
      }

      writeStorage('bloodgas_qc_session', result.data);
      // จำเฉพาะ username เท่านั้น — ห้ามเก็บรหัสผ่านใน localStorage
      if (rememberMe?.checked) writeStorage('bloodgas_remembered_login', { username });
      else writeStorage('bloodgas_remembered_login', null);

      window.location.href = '/';
    } catch (error) {
      const message = error instanceof TypeError
        ? 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่'
        : (error.message || 'เข้าสู่ระบบไม่สำเร็จ');
      setError(message);
      setSubmitting(false);
      isSubmitting = false;
      passwordInput?.focus();
      passwordInput?.select?.();
    }
  });
})();
