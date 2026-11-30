import { describe, expect, it } from 'vitest';
import { MATERIAL_MAX_BYTES, processMaterial } from '@studiq/server/lib/ai/material';
import { materialErrorKey, materialFileName, materialPartText } from '@/lib/ai-material';
import { ApiError } from '@/lib/api';

const encode = (text: string) => new TextEncoder().encode(text);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const MP3 = encode('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000');

describe('processMaterial', () => {
  it('reads text and trims it, with the length of what it returns', () => {
    expect(processMaterial('notes.txt', encode('  Mitosis has four phases.\n'))).toEqual({
      content: 'Mitosis has four phases.',
      length: 24,
    });
  });

  it.each(['notes.txt', 'notes.md', 'notes.markdown', 'NOTES.MD'])('reads %s', (name) => {
    expect(processMaterial(name, encode('Osmosis'))).toEqual({ content: 'Osmosis', length: 7 });
  });

  it('drops a byte order mark and keeps the text itself, diacritics included', () => {
    expect(processMaterial('pl.txt', encode('﻿Żółć gęślą jaźń'))).toEqual({
      content: 'Żółć gęślą jaźń',
      length: 15,
    });
  });

  it.each([
    ['an empty file', new Uint8Array(0)],
    ['white space only', encode(' \n\t ')],
    ['a byte order mark only', encode('﻿')],
  ])('answers EMPTY for %s', (_label, bytes) => {
    expect(processMaterial('notes.txt', bytes)).toEqual({ error: 'EMPTY' });
  });

  it('answers TOO_LARGE above the cap and reads a file exactly at it', () => {
    expect(processMaterial('big.txt', new Uint8Array(MATERIAL_MAX_BYTES + 1).fill(97))).toEqual({
      error: 'TOO_LARGE',
    });
    expect(processMaterial('edge.txt', new Uint8Array(MATERIAL_MAX_BYTES).fill(97))).toMatchObject({
      length: MATERIAL_MAX_BYTES,
    });
  });

  it.each([
    ['binary data', Uint8Array.from([0x41, 0x00, 0x42, 0x01])],
    ['bytes that are not UTF-8', Uint8Array.from([0xc3, 0x28, 0xa0, 0xa1])],
  ])('answers NOT_TEXT for %s named .txt', (_label, bytes) => {
    expect(processMaterial('notes.txt', bytes)).toEqual({ error: 'NOT_TEXT' });
  });

  it('decides by the bytes: an image or audio signature is unsupported whatever the name', () => {
    expect(processMaterial('photo.png', PNG)).toEqual({ error: 'UNSUPPORTED_TYPE' });
    expect(processMaterial('notes.txt', PNG)).toEqual({ error: 'UNSUPPORTED_TYPE' });
    expect(processMaterial('song.mp3', MP3)).toEqual({ error: 'UNSUPPORTED_TYPE' });
    expect(processMaterial('notes.md', MP3)).toEqual({ error: 'UNSUPPORTED_TYPE' });
  });

  it.each(['page.html', 'script.js', 'archive.zip', 'noextension', 'notes.txt.exe', '.txt.bak'])(
    'does not read %s as text: only what the picker offers is read',
    (name) => {
      expect(processMaterial(name, encode('Some text'))).toEqual({ error: 'UNSUPPORTED_TYPE' });
    },
  );
});

describe('the material part of a message', () => {
  it('round-trips the file name, whatever it holds', () => {
    for (const name of ['notes.txt', 'my "best" notes.md', 'żółć.txt', 'a":\n\nb.txt']) {
      expect(materialFileName(materialPartText(name, 'Body'))).not.toBeNull();
    }
    expect(materialFileName(materialPartText('notes.txt', 'Body'))).toBe('notes.txt');
  });

  it('does not take the user’s own text for a material part', () => {
    expect(materialFileName('Summarise this')).toBeNull();
    expect(materialFileName('Material from the attached file "')).toBeNull();
  });

  it('carries the content after the header, untouched', () => {
    const part = materialPartText('notes.txt', 'Line one\n\nLine two');
    expect(part.endsWith('Line one\n\nLine two')).toBe(true);
  });
});

const refused = (code: string) =>
  new ApiError('ERROR_UNPROCESSABLE_ENTITY', 422, {
    errors: [],
    properties: { file: { errors: [code] } },
  });

describe('materialErrorKey', () => {
  it.each([
    [new ApiError('ERROR_PAYLOAD_TOO_LARGE', 413), 'material_too_large'],
    [refused('MATERIAL_UNSUPPORTED_TYPE'), 'material_unsupported'],
    [refused('MATERIAL_NOT_TEXT'), 'material_not_text'],
    [refused('MATERIAL_EMPTY'), 'material_empty'],
    [refused('SOMETHING_ELSE'), 'material_upload_failed'],
    [new ApiError('ERROR_INTERNAL_SERVER', 500), 'material_upload_failed'],
    [new Error('network'), 'material_upload_failed'],
  ])('maps %# to a message key', (error, key) => {
    expect(materialErrorKey(error)).toBe(key);
  });
});
