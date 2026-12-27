import { describe, expect, it } from 'vitest';
import { wrapText } from '../src/lib/exportPng';

const ctx = { measureText: (text: string) => ({ width: [...text].length }) as TextMetrics };
describe('PNG course name wrapping', () => {
  it('fills both lines and does not truncate exactly fitting text', () => {
    expect(wrapText(ctx, 'ABCDEFGHIJ', 5, 2)).toEqual(['ABCDE', 'FGHIJ']);
    expect(wrapText(ctx, 'ABCDEFGHIJK', 5, 2)).toEqual(['ABCDE', 'FGHI…']);
    expect(wrapText(ctx, '中文课程名称测试', 4, 2)).toEqual(['中文课程', '名称测试']);
  });
  it('handles single-line truncation and an empty line budget', () => {
    expect(wrapText(ctx, 'abcdef', 4, 1)).toEqual(['abc…']);
    expect(wrapText(ctx, 'abcdef', 4, 0)).toEqual([]);
    expect(wrapText(ctx, 'a😀b😀c', 3, 2)).toEqual(['a😀b', '😀c']);
  });
});
