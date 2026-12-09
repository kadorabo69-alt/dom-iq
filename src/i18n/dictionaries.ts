const de = {
  'app.name': 'DomIQ',
  'app.loading': 'Modul wird geladen…',
  'lang.toggleAria': 'Sprache zwischen Deutsch und Polnisch wechseln',
  'nav.diagnostics': 'Diagnose',
  'nav.receipts': 'Belege',
  'nav.inventory': 'Inventar',
  'nav.vault': 'Tresor',
  'diagnostics.title': 'Pflanzen- & DIY-Diagnose',
  'diagnostics.subtitle': 'Foto aufnehmen für Schritt-für-Schritt-Hilfe bei Pflanzen & Technik.',
  'receipts.title': 'Beleg-Scanner',
  'receipts.subtitle': 'DE- & PL-Kassenbons automatisch kategorisieren und exportieren.',
  'inventory.title': 'Keller & Boxen',
  'inventory.subtitle': 'Boxen per Foto zweisprachig (DE+PL) taggen, suchen & per QR-Code beschriften.',
  'vault.title': 'Haushalt & Admin-Tresor',
  'vault.subtitle': 'Familien-Einladung, BYOK-Gastmodus, Kontingent & 1-Tap-Backup.',
  'stage.readyBadge': 'Stage 1 Basis aktiv',
  'security.zeroLeakNote': 'Zero-Leak aktiv: Keine API-Keys oder Admin-PINs im Client-Bundle.',
} as const;

export type TranslationKey = keyof typeof de;

const pl: Record<TranslationKey, string> = {
  'app.name': 'DomIQ',
  'app.loading': 'Ładowanie modułu…',
  'lang.toggleAria': 'Zmień język między niemieckim a polskim',
  'nav.diagnostics': 'Diagnoza',
  'nav.receipts': 'Paragony',
  'nav.inventory': 'Magazyn',
  'nav.vault': 'Sejf',
  'diagnostics.title': 'Diagnoza Roślin i DIY',
  'diagnostics.subtitle': 'Zrób zdjęcie, aby uzyskać instrukcję naprawy krok po kroku.',
  'receipts.title': 'Skaner Paragonów',
  'receipts.subtitle': 'Automatyczna kategoryzacja i eksport paragonów DE i PL.',
  'inventory.title': 'Piwnica i Pudełka',
  'inventory.subtitle': 'Dwujęzyczne tagowanie zdjęć (DE+PL), szybkie wyszukiwanie i etykiety QR.',
  'vault.title': 'Dom i Sejf Admina',
  'vault.subtitle': 'Zaproszenia WhatsApp, tryb gościa BYOK, limity i kopia zapasowa.',
  'stage.readyBadge': 'Baza Stage 1 aktywna',
  'security.zeroLeakNote': 'Zero-Leak aktywny: brak kluczy API i kodów PIN w kodzie aplikacji.',
};

export type Locale = 'de' | 'pl';

export const dictionaries: Record<Locale, Record<TranslationKey, string>> = {
  de,
  pl,
};
