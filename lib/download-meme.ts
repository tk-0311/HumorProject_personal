const width = 1080;
const height = 1920;
const cream = '#f8f8ef';
const ink = '#252923';
const lime = '#d5ed66';
const left = 84;
const contentWidth = width - left * 2;
const contentTop = 176;
const captionBottom = 1540;
const logoTop = 1630;
const fontFamily = 'Arial, sans-serif';

export function wrapMemeCaption(caption: string, maxWidth: number, measure: (text: string) => number): string[] {
  const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const lines: string[] = [];

  for (const paragraph of caption.split(/\r\n?|\n|\u2028|\u2029/u)) {
    let line = '';
    let spacing = '';
    for (const token of paragraph.replace(/\t/g, '    ').match(/ +|[^ ]+/gu) ?? []) {
      if (token.startsWith(' ')) {
        if (line) spacing = token;
        continue;
      }

      const candidate = line + spacing + token;
      spacing = '';
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }

      if (line) lines.push(line);
      line = '';
      if (measure(token) <= maxWidth) {
        line = token;
        continue;
      }

      const pieces = graphemes ? Array.from(graphemes.segment(token), part => part.segment) : Array.from(token);
      for (const piece of pieces) {
        if (line && measure(line + piece) > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += piece;
      }
    }
    lines.push(line);
  }

  return lines;
}

function sizeCaption(context: CanvasRenderingContext2D, caption: string, availableHeight: number, startingSize: number) {
  let size = startingSize;
  while (true) {
    context.font = `800 ${size}px ${fontFamily}`;
    const lines = wrapMemeCaption(caption, contentWidth, line => context.measureText(line).width);
    const lineHeight = size * 1.2;
    const textHeight = lines.length * lineHeight;
    if (textHeight <= availableHeight) return { lines, lineHeight, textHeight };
    // Shrink relative to both the height and the number of characters that can fit on one line.
    size *= Math.min(0.96, Math.sqrt(availableHeight / textHeight));
  }
}

function drawBrand(context: CanvasRenderingContext2D) {
  context.save();
  context.translate(left + 38, logoTop + 38);
  context.rotate(-8 * Math.PI / 180);
  context.beginPath();
  context.roundRect(-38, -38, 76, 76, 17);
  context.fillStyle = lime;
  context.fill();
  context.fillStyle = ink;
  context.font = `italic 800 42px ${fontFamily}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('hp', 0, -3);
  context.restore();

  context.fillStyle = ink;
  context.font = `800 52px ${fontFamily}`;
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.fillText('humorproject.', left + 100, logoTop + 38);
}

function drawMeme(context: CanvasRenderingContext2D, caption: string, image?: HTMLImageElement) {
  context.fillStyle = cream;
  context.fillRect(0, 0, width, height);

  let captionTop = contentTop;
  if (image) {
    const scale = Math.min(contentWidth / image.naturalWidth, 930 / image.naturalHeight);
    const photoWidth = image.naturalWidth * scale;
    const photoHeight = image.naturalHeight * scale;
    const photoLeft = (width - photoWidth) / 2;
    const photoTop = contentTop + Math.min(110, (930 - photoHeight) / 2);
    context.save();
    context.beginPath();
    context.roundRect(photoLeft, photoTop, photoWidth, photoHeight, 26);
    context.clip();
    context.drawImage(image, photoLeft, photoTop, photoWidth, photoHeight);
    context.restore();
    captionTop = photoTop + photoHeight + 60;
  }

  const remainingHeight = captionBottom - captionTop;
  const { lines, lineHeight, textHeight } = sizeCaption(context, caption.trim(), remainingHeight, image ? 88 : 112);
  if (!image) captionTop += (remainingHeight - textHeight) / 2;
  context.fillStyle = ink;
  context.textBaseline = 'top';
  lines.forEach((line, index) => context.fillText(line, left, captionTop + index * lineHeight, contentWidth));
  drawBrand(context);
}

async function loadPhoto(imageUrl: string): Promise<Blob> {
  try {
    const url = new URL(imageUrl, window.location.origin);
    if (url.origin !== window.location.origin) throw new Error();
    url.searchParams.set('export', '1');
    const response = await fetch(url, { mode: 'same-origin', redirect: 'error' });
    if (!response.ok) throw new Error();
    return await response.blob();
  } catch {
    throw new Error('The meme photo could not be loaded. Try again.');
  }
}

async function decodePhoto(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    return image;
  } catch {
    throw new Error('The meme photo could not be opened. Try again.');
  }
}

export async function downloadMeme({ captionId, caption, imageUrl }: { captionId: string; caption: string; imageUrl?: string }): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not prepare the meme download.');

  const photoUrl = imageUrl ? URL.createObjectURL(await loadPhoto(imageUrl)) : undefined;
  try {
    drawMeme(context, caption, photoUrl ? await decodePhoto(photoUrl) : undefined);
  } finally {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
  }

  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('The meme download could not be created. Try again.'));
  }, 'image/png'));

  const url = URL.createObjectURL(png);
  const link = document.createElement('a');
  link.href = url;
  link.download = `humorproject-meme-${captionId}.png`;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give the browser time to read the object URL after it starts the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
