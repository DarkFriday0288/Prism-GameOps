"""Only accept a visible login QR from the official browser page."""
import asyncio
import base64
import binascii

# The creator landing page often renders a large 800x629 guide before the
# actual 512x512 QR. Never search the whole page by area or return that guide.
_CANDIDATES = r"""() => {
  const codes = [];
  for (const el of document.querySelectorAll('img, canvas')) {
    const label = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('alt') || '');
    if (!/二维码|qr\s*code/i.test(label) &&
        !el.closest('#douyin_login_comp_scan_code_qrcode, #douyin_login_comp_scan_code, .login-qrcode')) continue;
    const {width, height} = el.getBoundingClientRect();
    const w = el.naturalWidth || el.width, h = el.naturalHeight || el.height;
    if (Math.min(width, height) < 72 || Math.min(w,h) < 96 || Math.max(w,h) > 2048 ||
        Math.abs(w-h) > w*0.08 || getComputedStyle(el).visibility === 'hidden') continue;
    try {
      const src = el.tagName === 'CANVAS' ? el.toDataURL('image/png') : el.currentSrc || el.src;
      if (src && src.length <= 2000000 && /^data:image\/(png|jpeg|webp);base64,/i.test(src)) codes.push(src);
    } catch (_) { /* Skip a canvas if its pixels are not available. */ }
    if (codes.length === 4) break;
  }
  return codes;
}"""


def has_qr_geometry(src: str) -> bool:
    """Check QR finder patterns, without reading the sign-in payload."""
    import cv2
    import numpy as np

    try:
        raw = base64.b64decode(src.split(",", 1)[1], validate=True)
        if not raw:
            return False
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
        if image is None:
            return False
        h, w = image.shape
        if min(w, h) < 96 or max(w, h) > 2048 or abs(w - h) > w * 0.08:
            return False
        bordered = cv2.copyMakeBorder(image, 40, 40, 40, 40, cv2.BORDER_CONSTANT, value=255)
        return bool(cv2.QRCodeDetector().detect(bordered)[0])
    except (cv2.error, ValueError, IndexError, binascii.Error):
        return False


async def read_qr(page) -> str:
    for frame in page.frames:
        try:
            candidates = await frame.evaluate(_CANDIDATES)
        except Exception:
            if page.is_closed():
                raise
            continue  # Frame may have navigated while the page was loading.
        for src in candidates or ():
            if await asyncio.to_thread(has_qr_geometry, src):
                return src
    return ""


async def wait_for_qr(page, timeout: float = 35) -> str:
    deadline = asyncio.get_running_loop().time() + timeout
    while not page.is_closed():
        src = await read_qr(page)
        if src:
            return src
        if asyncio.get_running_loop().time() >= deadline:
            break
        await asyncio.sleep(0.5)
    return ""
