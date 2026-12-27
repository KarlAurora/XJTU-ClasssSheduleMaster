import { it, expect } from 'vitest';
import { inferTermCodeFromBatch } from '../server/course/jwxtClient';
it('automatic term inference can correctly infer the next term',()=>{
  const terms=[{code:'2026-2027-1',name:'first'},{code:'2026-2027-2',name:'second'}];
  expect(inferTermCodeFromBatch('2026-2027学年第二学期','',terms,'2026-2027-1')).toBe('2026-2027-2');
});

it('infers the term from a standalone JWXT snapshot even when its title is not parseable', () => {
  const terms = [{code:'2026-2027-1', name:'first'}, {code:'2026-2027-2', name:'second'}];
  expect(inferTermCodeFromBatch('全校课表', 'JWXT-2026-2027-2', terms, '2026-2027-1')).toBe('2026-2027-2');
});
