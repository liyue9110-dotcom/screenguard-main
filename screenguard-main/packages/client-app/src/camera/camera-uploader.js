module.exports = {
  async uploadSnapshot({ apiBase, token, sessionId, blob, filename }) {
    const form = new FormData();
    form.append('session_id', String(sessionId));
    form.append('file', blob, filename || `${sessionId}_${Date.now()}.jpg`);

    const response = await fetch(new URL('/api/security/camera-snapshot', apiBase), {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: form
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`UPLOAD_SNAPSHOT_FAILED: ${response.status} ${detail}`);
    }
    return response.json();
  }
};
