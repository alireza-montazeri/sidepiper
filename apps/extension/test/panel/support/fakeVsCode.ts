import { beforeEach } from 'vitest';
import { picture, readPicture } from '../../../../../test/support/pictures';
import type { PanelMessage } from '../../../src/panel/messages';

/** Stands in for the part of VS Code that the panel can reach. Import it before anything from the panel. */
export const fakeVsCode = {
  /** Everything the panel told the extension, oldest first. */
  told: [] as PanelMessage[],
  /** What VS Code keeps for the panel while it is hidden. It ends up in a file. */
  saved: undefined as unknown,
  /** How many times the panel has saved it. */
  saves: 0,
  /** Passes on what the panel says, to an extension that a test runs. */
  deliver: undefined as ((message: PanelMessage) => void) | undefined,
};

beforeEach(() => {
  fakeVsCode.told = [];
  fakeVsCode.saved = undefined;
  fakeVsCode.saves = 0;
  fakeVsCode.deliver = undefined;
});

Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: PanelMessage) => {
      fakeVsCode.told.push(message);
      fakeVsCode.deliver?.(message);
    },
    getState: () => fakeVsCode.saved,
    setState: (state: unknown) => {
      fakeVsCode.saved = state;
      fakeVsCode.saves += 1;
    },
  }),
});

/** What a stand-in canvas holds: how detailed the picture drawn last was, in bytes per pixel of its file. */
interface Drawn {
  readonly detail: number;
}

/** Bytes per pixel. JPEG comes out much the same size whatever is drawn. */
const JPEG_DETAIL = 0.15;

class FakeImageBitmap implements Drawn {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly detail: number,
  ) {}

  close(): void {
    // Holds nothing.
  }
}

/** As Chromium does, also for a picture it can't decode. */
async function createImageBitmap(blob: Blob): Promise<FakeImageBitmap> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const read = readPicture(bytes);
  if (!read || read.width === 0 || read.height === 0) throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
  return new FakeImageBitmap(read.width, read.height, bytes.length / (read.width * read.height));
}

class FakeOffscreenCanvas {
  #drawn: Drawn = { detail: 0 };

  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  getContext(kind: string) {
    if (kind !== '2d') return null;
    return {
      fillStyle: '',
      imageSmoothingQuality: 'low',
      fillRect: () => undefined,
      drawImage: (drawn: Drawn) => {
        this.#drawn = drawn;
      },
    };
  }

  /** PNG keeps every detail, so it is as detailed as what was drawn: small for a screenshot, large for a photo. */
  convertToBlob({ type = 'image/png' }: { type?: string; quality?: number } = {}): Promise<Blob> {
    const kind = type === 'image/jpeg' ? 'jpeg' : 'png';
    const detail = kind === 'jpeg' ? JPEG_DETAIL : this.#drawn.detail;
    return Promise.resolve(new Blob([picture(kind, this.width, this.height, { size: Math.round(this.width * this.height * detail) })], { type }));
  }
}

/**
 * VS Code shows the panel in Chromium, which decodes and draws pictures. jsdom can't, so these stand in, for the test
 * pictures only. Decoding reads the size from the header, and fails where there is none.
 */
Object.assign(globalThis, { createImageBitmap, OffscreenCanvas: FakeOffscreenCanvas });
