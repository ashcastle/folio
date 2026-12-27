import {afterEach,expect,test} from 'vitest';
import {resolveLocale,storeLocale,readLocalePreference,LOCALE_STORAGE_KEY} from '../vendor/rhwp/studio/src/i18n/resolve';
import ko from '../vendor/rhwp/studio/src/i18n/locales/ko';
import en from '../vendor/rhwp/studio/src/i18n/locales/en';

afterEach(()=>localStorage.removeItem(LOCALE_STORAGE_KEY));
test('한국어 기본값과 사용자가 고른 표시 언어를 구분한다',()=>{
  expect(readLocalePreference()).toBe('ko');
  expect(resolveLocale({navigator:'en-US'})).toBe('ko');
  storeLocale('en');
  expect(resolveLocale({navigator:'ko-KR',stored:readLocalePreference()})).toBe('en');
  storeLocale('auto');
  expect(readLocalePreference()).toBe('auto');
  expect(resolveLocale({navigator:'en-GB',stored:readLocalePreference()})).toBe('en');
  expect(resolveLocale({navigator:'de-DE',stored:readLocalePreference()})).toBe('ko');
  expect(resolveLocale({search:'?lang=ko',stored:'en'})).toBe('ko');
});
test('한글 편집기 표시 언어 설정의 번역과 치환 변수를 함께 유지한다',()=>{
  const keys=Object.keys(ko).filter(key=>key.startsWith('dialog.options.')||key.startsWith('ui.chart.data.dialog.'));
  expect(keys).toContain('dialog.options.displayLanguage');
  for(const k of keys as (keyof typeof ko)[]){
    const translated=(en as Record<string,string>)[k];
    expect(translated,k).toBeTruthy();
    expect(translated.match(/\{[^}]+\}/g)?.sort(),k).toEqual(ko[k].match(/\{[^}]+\}/g)?.sort());
  }
});
