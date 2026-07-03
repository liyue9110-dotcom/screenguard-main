const { desktopCapturer } = require('electron');

async function listWindows() {
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    fetchWindowIcons: true,
    thumbnailSize: { width: 320, height: 180 }
  });

  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    display_id: s.display_id || null,
    app_icon: s.appIcon ? s.appIcon.toDataURL() : null,
    thumbnail: s.thumbnail ? s.thumbnail.toDataURL() : null
  }));
}

module.exports = {
  listWindows
};
