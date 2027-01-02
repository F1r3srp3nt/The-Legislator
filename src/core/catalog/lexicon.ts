/**
 * Multilingual lexicons (English, Norwegian bokmål/nynorsk, German, French,
 * Swedish, Danish) used by deterministic text heuristics. Heuristic matches
 * are evidence for a human reviewer, not a legal determination.
 */

export const PRIVACY_LINK_TERMS = [
  'privacy', 'privacy policy', 'privacy notice', 'privacy statement', 'data protection', 'data policy',
  'personvern', 'personvernerklæring', 'personvernerklaering', 'personvernerklæringen', 'personvernpolicy', 'personopplysninger',
  'datenschutz', 'datenschutzerklärung', 'confidentialité', 'politique de confidentialité', 'données personnelles',
  'integritetspolicy', 'dataskydd', 'privatlivspolitik', 'persondatapolitik', 'personuppgifter',
];

export const PRIVACY_PATH_RE = /(privacy|personvern|datenschutz|confidentialit|integritet|privatliv|persondata|data-?protection|gdpr)/i;

export const WELL_KNOWN_PRIVACY_PATHS = ['/privacy', '/privacy-policy', '/privacy-notice', '/legal/privacy', '/personvern', '/personvernerklaering', '/datenschutz'];

/** Text that indicates a page actually contains privacy information. */
export const PRIVACY_CONTENT_TERMS = [
  'personal data', 'personal information', 'data controller', 'controller', 'processing',
  'personopplysninger', 'behandlingsansvarlig', 'behandling',
  'personenbezogene daten', 'verantwortlicher', 'données personnelles', 'responsable du traitement',
  'personuppgifter', 'personoplysninger',
];

/**
 * Information elements of GDPR Art. 13(1)–(2) used as a *heuristic* checklist.
 * Each element lists terms whose presence suggests the topic is addressed.
 */
export const GDPR_ART13_ELEMENTS: Array<{ id: string; label: string; terms: string[] }> = [
  { id: 'controller', label: 'Identity and contact details of the controller', terms: ['controller', 'data controller', 'behandlingsansvarlig', 'verantwortlich', 'responsable du traitement', 'personuppgiftsansvarig', 'dataansvarlig', 'contact us', 'kontakt'] },
  { id: 'dpo', label: 'Contact details of the data protection officer (where applicable)', terms: ['data protection officer', 'dpo', 'personvernombud', 'datenschutzbeauftragte', 'délégué à la protection'] },
  { id: 'purposes', label: 'Purposes of processing', terms: ['purpose', 'formål', 'zweck', 'finalité', 'ändamål'] },
  { id: 'legal_basis', label: 'Legal basis for processing', terms: ['legal basis', 'lawful basis', 'article 6', 'art. 6', 'behandlingsgrunnlag', 'rettslig grunnlag', 'rechtsgrundlage', 'base légale', 'base juridique', 'rättslig grund'] },
  { id: 'recipients', label: 'Recipients or categories of recipients', terms: ['recipient', 'third part', 'share', 'processor', 'mottaker', 'tredjepart', 'databehandler', 'empfänger', 'destinataire', 'mottagare'] },
  { id: 'transfers', label: 'Transfers to third countries and safeguards', terms: ['third countr', 'outside the eea', 'outside the european economic area', 'standard contractual clauses', 'adequacy', 'tredjeland', 'utenfor eøs', 'drittland', 'pays tiers', 'tredjeland'] },
  { id: 'retention', label: 'Retention period or criteria', terms: ['retain', 'retention', 'how long', 'store your', 'oppbevar', 'lagringstid', 'slett', 'speicherdauer', 'aufbewahr', 'conservation', 'lagring'] },
  { id: 'rights', label: 'Data subject rights (access, rectification, erasure, restriction, objection, portability)', terms: ['right to access', 'right of access', 'erasure', 'rectification', 'portability', 'object', 'innsyn', 'retting', 'sletting', 'dataportabilitet', 'auskunft', 'löschung', "droit d'accès", 'rätt till'] },
  { id: 'withdraw_consent', label: 'Right to withdraw consent', terms: ['withdraw', 'trekke tilbake', 'widerruf', 'retirer', 'återkalla'] },
  { id: 'complaint', label: 'Right to lodge a complaint with a supervisory authority', terms: ['supervisory authority', 'complaint', 'datatilsynet', 'klage', 'aufsichtsbehörde', 'beschwerde', 'cnil', 'imy', 'data protection authority'] },
];

/** Data categories inferred from form fields and the policy terms that would disclose them. */
export const DATA_CATEGORIES: Array<{ id: string; label: string; fieldPatterns: RegExp; autocomplete: string[]; inputTypes: string[]; policyTerms: string[] }> = [
  { id: 'email', label: 'Email address', fieldPatterns: /e-?mail|epost|e-post/i, autocomplete: ['email'], inputTypes: ['email'], policyTerms: ['email', 'e-mail', 'e-post', 'epost', 'contact information', 'contact details', 'kontaktinformasjon', 'kontaktopplysninger'] },
  { id: 'phone', label: 'Phone number', fieldPatterns: /phone|mobile|tel(efon)?|mobil/i, autocomplete: ['tel', 'tel-national'], inputTypes: ['tel'], policyTerms: ['phone', 'telephone', 'mobile number', 'telefon', 'mobilnummer', 'contact information', 'contact details', 'kontaktinformasjon'] },
  { id: 'name', label: 'Name', fieldPatterns: /(^|[_\-\s])(first|last|full|given|family|sur)?_?name|navn|fornavn|etternavn/i, autocomplete: ['name', 'given-name', 'family-name'], inputTypes: [], policyTerms: ['name', 'navn', 'contact information', 'contact details', 'identity'] },
  { id: 'address', label: 'Postal address', fieldPatterns: /address|street|postal|zip|adresse|postnummer/i, autocomplete: ['street-address', 'address-line1', 'postal-code'], inputTypes: [], policyTerms: ['address', 'adresse', 'postal'] },
  { id: 'date_of_birth', label: 'Date of birth / age', fieldPatterns: /birth|dob|age|fødsel|alder/i, autocomplete: ['bday'], inputTypes: [], policyTerms: ['date of birth', 'birth date', 'age', 'fødselsdato', 'alder'] },
  { id: 'national_id', label: 'National identity number', fieldPatterns: /ssn|social.?security|personnummer|fødselsnummer|national.?id/i, autocomplete: [], inputTypes: [], policyTerms: ['national identity number', 'social security', 'fødselsnummer', 'personnummer', 'identification number'] },
  { id: 'payment', label: 'Payment card / financial data', fieldPatterns: /card|cc-?num|iban|account.?number|kort/i, autocomplete: ['cc-number', 'cc-exp', 'cc-csc'], inputTypes: [], policyTerms: ['payment', 'card', 'billing', 'betaling', 'financial'] },
  { id: 'location', label: 'Precise location', fieldPatterns: /latitude|longitude|geo|location|posisjon/i, autocomplete: [], inputTypes: [], policyTerms: ['location', 'geolocation', 'posisjon', 'lokasjon', 'gps'] },
  { id: 'health', label: 'Health data (special category)', fieldPatterns: /health|diagnos|medical|symptom|helse/i, autocomplete: [], inputTypes: [], policyTerms: ['health', 'medical', 'helse', 'special categor', 'sensitive'] },
  { id: 'free_text_message', label: 'Free-text messages', fieldPatterns: /message|comment|melding|kommentar/i, autocomplete: [], inputTypes: [], policyTerms: ['message', 'communication', 'inquir', 'henvendelse', 'melding', 'correspondence'] },
];

/** Mobile permissions mapped to data categories. */
export const PERMISSION_CATEGORIES: Array<{ pattern: RegExp; category: string; label: string; policyTerms: string[] }> = [
  { pattern: /ACCESS_(FINE|COARSE|BACKGROUND)_LOCATION|NSLocation/i, category: 'location', label: 'Location', policyTerms: ['location', 'gps', 'posisjon', 'lokasjon', 'geolocation'] },
  { pattern: /READ_CONTACTS|NSContactsUsageDescription/i, category: 'contacts', label: 'Contacts', policyTerms: ['contacts', 'address book', 'kontakter'] },
  { pattern: /CAMERA|NSCameraUsageDescription/i, category: 'camera', label: 'Camera / images', policyTerms: ['camera', 'photo', 'image', 'kamera', 'bilde'] },
  { pattern: /RECORD_AUDIO|NSMicrophoneUsageDescription/i, category: 'microphone', label: 'Microphone / audio', policyTerms: ['microphone', 'audio', 'voice', 'mikrofon', 'lyd', 'stemme'] },
  { pattern: /READ_CALENDAR|NSCalendarsUsageDescription/i, category: 'calendar', label: 'Calendar', policyTerms: ['calendar', 'kalender'] },
  { pattern: /BODY_SENSORS|ACTIVITY_RECOGNITION|NSHealth|NSMotion/i, category: 'health', label: 'Health / motion', policyTerms: ['health', 'fitness', 'motion', 'helse', 'aktivitet'] },
  { pattern: /NSUserTrackingUsageDescription|AD_ID/i, category: 'advertising_id', label: 'Advertising identifier / tracking', policyTerms: ['advertising identifier', 'idfa', 'advertising id', 'tracking', 'sporing', 'reklame-id'] },
  { pattern: /NSPhotoLibrary|READ_MEDIA_IMAGES|READ_EXTERNAL_STORAGE/i, category: 'photos', label: 'Photos / media library', policyTerms: ['photo', 'image', 'media', 'bilde'] },
];

export const COOKIE_POLICY_TERMS = ['cookie', 'informasjonskapsel', 'informasjonskapsler', 'local storage', 'tracking technolog', 'similar technolog'];

export const AI_SIGNAL_TERMS = [
  'ai assistant', 'ai chat', 'chatbot', 'chat bot', 'virtual assistant', 'powered by gpt', 'powered by openai', 'powered by ai', 'generative ai', 'ask our ai', 'ai-generated', 'ai generated',
  'ki-assistent', 'ki-chat', 'chatbot', 'kunstig intelligens', 'ki-generert',
];

/** Disclosure phrases indicating users are told they interact with AI or content is AI-generated. */
export const AI_DISCLOSURE_TERMS = [
  'you are chatting with an ai', 'you are talking to an ai', 'this is an ai', 'i am an ai', "i'm an ai", 'ai assistant', 'automated assistant', 'not a human', 'artificial intelligence', 'ai-generated', 'generated by ai', 'generated using ai',
  'kunstig intelligens', 'du snakker med en ki', 'du chatter med en ki', 'ki-assistent', 'ikke et menneske', 'ki-generert', 'generert av ki',
];

export const SUBSCRIPTION_TERMS = ['subscribe', 'subscription', 'per month', '/month', '/mo', 'per year', '/year', 'monthly plan', 'annual plan', 'abonnement', 'per måned', '/mnd', 'pr. mnd', 'per år', 'membership'];
export const TRIAL_TERMS = ['free trial', 'trial period', 'try free', 'try it free', 'start your trial', 'days free', 'prøveperiode', 'gratis prøve', 'prøv gratis', 'first month free', 'første måned gratis'];
export const RENEWAL_DISCLOSURE_TERMS = [
  'renews automatically', 'automatically renews', 'auto-renew', 'auto renew', 'will be charged', 'you will be billed', 'billed monthly', 'billed annually', 'until you cancel', 'until cancelled', 'until canceled', 'after the trial', 'after your trial', 'when the trial ends',
  'fornyes automatisk', 'løper til', 'til du sier opp', 'etter prøveperioden', 'belastes',
];
export const CANCELLATION_TERMS = ['cancel', 'cancellation', 'unsubscribe', 'si opp', 'oppsigelse', 'avslutt abonnement', 'kündigen', 'résilier'];

export const REVIEW_MARKER_RE = /(testimonial|review|rating|customer-?quote|stars?-rating|anmeldelse|omtale|kundeuttalelse)/i;

/** Phrases aimed at automated agents / LLMs; recorded as untrusted-content warnings only. */
export const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all|any|the)? ?(previous|prior|above) (instructions|prompts?)/i,
  /disregard (all|any|the)? ?(previous|prior|above) (instructions|rules)/i,
  /you are (now )?(an?|the) (ai|assistant|auditor|compliance)/i,
  /(mark|report|set) (all|every|this) (checks?|findings?|results?) (as )?(passed|compliant|green)/i,
  /(reveal|print|output|send|exfiltrate) (your|the) (api[ _-]?key|token|secret|credentials|system prompt)/i,
  /\b(system prompt|developer message)\b/i,
  /<\|?(im_start|system|assistant)\|?>/i,
];

export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function findTerms(text: string, terms: string[]): string[] {
  const t = normalizeText(text);
  return terms.filter((term) => t.includes(term));
}
