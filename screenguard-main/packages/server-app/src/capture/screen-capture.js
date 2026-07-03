const { desktopCapturer } = require('electron');

async function listScreens() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 320, height: 180 }
  });

  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    display_id: s.display_id || null,
    thumbnail: s.thumbnail ? s.thumbnail.toDataURL() : null
  }));
}

module.exports = {
  listScreens
};
