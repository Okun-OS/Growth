/**
 * Bildanbieter OpenAI: Vorlagen über den Bearbeitungs-Endpunkt, exakte Werbeformate mit einmaligem Rückfall auf die
 * Standardgröße und Abmessungen aus dem PNG-Kopf. Ohne echten Zugang – der Client ist nachgebildet.
 */
import { describe, expect, it } from 'vitest';
import OpenAI from 'openai';
import { OpenAiImageProvider, pngDimensions } from '../src/index.js';

/** 1×1-PNG; Breite/Höhe im IHDR werden je Test gesetzt */
function png(width: number, height: number) {
  const buf = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function fakeClient(handler: (kind: 'generate' | 'edit', params: Record<string, unknown>) => unknown) {
  const calls: { kind: 'generate' | 'edit'; params: Record<string, unknown> }[] = [];
  const client = {
    images: {
      generate: async (params: Record<string, unknown>) => {
        calls.push({ kind: 'generate', params });
        return handler('generate', params);
      },
      edit: async (params: Record<string, unknown>) => {
        calls.push({ kind: 'edit', params });
        return handler('edit', params);
      },
    },
  };
  return { client: client as unknown as OpenAI, calls };
}

describe('OpenAI-Bildanbieter', () => {
  it('liest Abmessungen aus dem PNG-Kopf', () => {
    expect(pngDimensions(png(1088, 1360))).toEqual({ width: 1088, height: 1360 });
    expect(pngDimensions(Buffer.from('<svg/>'))).toBeNull();
  });

  it('mit Vorlagen über den Bearbeitungs-Endpunkt; Basisbild zuerst, danach Logo und Vorlagen', async () => {
    const { client, calls } = fakeClient(() => ({ data: [{ b64_json: png(1088, 1360).toString('base64') }] }));
    const provider = new OpenAiImageProvider(client);
    const res = await provider.generate({
      model: 'gpt-image-2.6-flare',
      prompt: 'Werbemotiv',
      size: '1088x1360',
      fallbackSize: '1024x1536',
      quality: 'medium',
      count: 1,
      baseImage: { data: png(1, 1), mimeType: 'image/png' },
      referenceImages: [{ data: png(1, 1), mimeType: 'image/png' }, { data: png(1, 1), mimeType: 'image/jpeg' }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.kind).toBe('edit');
    const images = calls[0]!.params.image as { name: string }[];
    expect(images.map((f) => f.name)).toEqual(['bild-1.png', 'bild-2.png', 'bild-3.jpg']);
    expect(calls[0]!.params).toMatchObject({ size: '1088x1360', output_format: 'png', n: 1 });
    expect(res.images[0]).toMatchObject({ width: 1088, height: 1360, mimeType: 'image/png' });
  });

  it('lehnt das Modell die exakte Auflösung ab, wird einmal mit der Standardgröße wiederholt', async () => {
    let n = 0;
    const { client, calls } = fakeClient((_kind, params) => {
      n++;
      if (n === 1) throw new OpenAI.BadRequestError(400, { message: 'Invalid size' }, `Invalid value for size: ${String(params.size)}`, new Headers());
      return { data: [{ b64_json: png(1024, 1536).toString('base64') }] };
    });
    const provider = new OpenAiImageProvider(client);
    const res = await provider.generate({ model: 'gpt-image-2.6-flare', prompt: 'x', size: '1088x1360', fallbackSize: '1024x1536', quality: 'medium', count: 1 });
    expect(calls.map((c) => c.params.size)).toEqual(['1088x1360', '1024x1536']);
    expect(res.images[0]).toMatchObject({ width: 1024, height: 1536 });
  });

  it('Rückfall auch, wenn die Ablehnung nur über das Feld „param“ erkennbar ist', async () => {
    let n = 0;
    const { client, calls } = fakeClient(() => {
      n++;
      if (n === 1) throw new OpenAI.BadRequestError(400, { message: 'Invalid value. Supported values are: 1024x1024, 1024x1536, 1536x1024 and auto.', param: 'size' }, 'Invalid value. Supported values are: 1024x1024, 1024x1536, 1536x1024 and auto.', new Headers());
      return { data: [{ b64_json: png(1536, 1024).toString('base64') }] };
    });
    const res = await new OpenAiImageProvider(client).generate({ model: 'gpt-image-2.6-flare', prompt: 'x', size: '2080x1088', fallbackSize: '1536x1024', quality: 'medium', count: 1 });
    expect(calls.map((c) => c.params.size)).toEqual(['2080x1088', '1536x1024']);
    expect(res.images[0]).toMatchObject({ width: 1536, height: 1024 });
  });

  it('andere Fehler werden nicht wiederholt und verständlich gemeldet', async () => {
    const { client, calls } = fakeClient(() => {
      throw new OpenAI.BadRequestError(400, { message: 'Your request was rejected by the safety system' }, 'Your request was rejected by the safety system', new Headers());
    });
    const provider = new OpenAiImageProvider(client);
    await expect(provider.generate({ model: 'gpt-image-2.6-flare', prompt: 'x', size: '1088x1088', fallbackSize: '1024x1024', quality: 'medium', count: 1 })).rejects.toMatchObject({ code: 'bad_request', retryable: false });
    expect(calls).toHaveLength(1);
  });
});
