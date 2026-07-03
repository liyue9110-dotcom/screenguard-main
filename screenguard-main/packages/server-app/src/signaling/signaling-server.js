const { getModuleLogger } = require('../utils/logger');

const logger = getModuleLogger('signaling');

function setupSignalingServer(app, { onVoiceEvent } = {}) {
  const signalingClients = new Set();
  const statusClients = new Set();
  const roleClients = new Map();

  function send(ws, payload) {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload));
  }

  app.ws('/ws/signaling', (ws) => {
    signalingClients.add(ws);
    ws.meta = { role: 'unknown' };
    logger.info('Signaling websocket connected', {
      channel: 'signaling',
      clients: signalingClients.size
    });

    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch (_error) {
        logger.warn('Invalid signaling payload JSON');
        return;
      }

      if (data.type === 'register') {
        const role = data.role === 'server' ? 'server' : 'client';
        ws.meta.role = role;
        roleClients.set(role, ws);
        send(ws, { type: 'register-ack', role });
        return;
      }

      const payload = {
        ...data,
        from: data.from || ws.meta.role || 'unknown'
      };

      if (typeof onVoiceEvent === 'function' && ['call-request', 'call-accept', 'call-reject', 'call-end'].includes(payload.type)) {
        Promise.resolve(onVoiceEvent(payload)).catch((error) => {
          logger.error('Voice event handler failed', {
            type: payload.type,
            sessionId: payload.session_id,
            error
          });
        });
      }

      if (payload.to && roleClients.get(payload.to) && roleClients.get(payload.to) !== ws) {
        send(roleClients.get(payload.to), payload);
        return;
      }

      for (const client of signalingClients) {
        if (client !== ws && client.readyState === 1) {
          client.send(JSON.stringify(payload));
        }
      }
    });

    ws.on('close', () => {
      signalingClients.delete(ws);
      if (ws.meta?.role && roleClients.get(ws.meta.role) === ws) {
        roleClients.delete(ws.meta.role);
      }
      logger.info('Signaling websocket closed', {
        channel: 'signaling',
        role: ws.meta?.role || 'unknown',
        clients: signalingClients.size
      });
    });
  });

  app.ws('/ws/status', (ws) => {
    statusClients.add(ws);
    logger.debug('Status websocket connected', { clients: statusClients.size });
    ws.on('close', () => {
      statusClients.delete(ws);
      logger.debug('Status websocket closed', { clients: statusClients.size });
    });
  });

  return {
    broadcastStatus(payload) {
      const message = JSON.stringify(payload);
      for (const ws of statusClients) {
        if (ws.readyState === 1) ws.send(message);
      }
    }
  };
}

module.exports = {
  setupSignalingServer
};
