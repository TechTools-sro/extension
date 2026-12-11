export const cs = /^cs\b/i.test(globalThis.chrome?.i18n?.getUILanguage?.() ?? '');
export const locale = cs ? 'cs' : 'en';

export function strings(en, czech) {
  return cs ? czech : en;
}
