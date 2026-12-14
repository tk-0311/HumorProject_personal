import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wrapMemeCaption } from '../lib/download-meme';

const characterWidth = (text: string) => Array.from(text).length;

test('download captions wrap at word boundaries and preserve explicit line breaks', () => {
  assert.deepEqual(wrapMemeCaption('My major is free popcorn.', 13, characterWidth), ['My major is', 'free popcorn.']);
  assert.deepEqual(wrapMemeCaption('A  balanced\r\n\r\nmeal.', 15, characterWidth), ['A  balanced', '', 'meal.']);
});

test('long codes and words fit each line without dropping characters', () => {
  const caption = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(10);
  const lines = wrapMemeCaption(caption, 16, characterWidth);
  assert.equal(lines.join(''), caption);
  assert.ok(lines.every(line => characterWidth(line) <= 16));
});

test('a long run of complex Unicode wraps without splitting grapheme clusters', () => {
  const graphemes = ['👩🏽‍💻', 'e\u0301', '🏳️‍🌈', '🇺🇸'];
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const graphemeWidth = (text: string) => Array.from(segmenter.segment(text)).length;
  assert.deepEqual(wrapMemeCaption(graphemes.join(''), 1, graphemeWidth), graphemes);
});
