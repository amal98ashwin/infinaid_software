// Same-origin API requests use the HttpOnly local session cookie.
(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await originalFetch(...args);
    const url = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
    if (url.origin === location.origin && url.pathname.startsWith('/api/') && response.status === 401) {
      location.replace('/login');
      throw new Error('Your session has ended. Please log in again.');
    }
    return response;
  };
  addEventListener('DOMContentLoaded', async () => {
    const bar = document.querySelector('.topbar');
    if (!bar) return;
    const button = document.createElement('button');
    button.className = 'btn'; button.textContent = 'Sign out'; button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      try {
        const response = await originalFetch('/auth/logout', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if (!response.ok) throw Error('Sign out failed. Please try again.');
        location.replace('/login');
      } catch (error) { alert(error.message); button.disabled = false; }
    };
    bar.append(button);
    try {
      const response = await originalFetch('/auth/me');
      if (response.status === 401) { location.replace('/login'); return; }
      const account = await response.json(); button.title = 'Signed in as ' + account.email;
    } catch (_) { /* API requests independently enforce the session. */ }
  });
  addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
