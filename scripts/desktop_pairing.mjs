// The QR code of an app under test, read by the app's own reader from the
// squares it drew, as the new device's camera would see them. The text holds
// the one-time code: keep it in memory, never print it.
export async function scanShownCode(window) {
  const text = await window.run(`
    const svg = document.querySelector('.pair-qr');
    const side = svg.viewBox.baseVal.width, scale = 6, width = side * scale;
    const grey = new Uint8Array(width * width).fill(255);
    for (const [, x, y] of svg.querySelector('path').getAttribute('d').matchAll(/M(\\d+) (\\d+)/g)) {
      for (let row = 0; row < scale; row++) {
        const start = (y * scale + row) * width + x * scale;
        grey.fill(0, start, start + scale);
      }
    }
    let bytes = '';
    for (let at = 0; at < grey.length; at += 8192) bytes += String.fromCharCode(...grey.subarray(at, at + 8192));
    window.__scan = undefined;
    window.__TAURI_INTERNALS__.invoke('mesh_read_code', { width, grey: btoa(bytes) })
      .then((result) => { window.__scan = result; }, (error) => { window.__scan = { failed: JSON.stringify(error) }; });
    return true;`) && await window.until("return window.__scan");
  if (text.seen !== "code") throw new Error(`the shown QR code was not read: ${text.failed ?? text.seen}`);
  return text.text;
}
