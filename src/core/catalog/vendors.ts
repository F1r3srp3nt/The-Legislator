/**
 * Vendor catalog used to recognise third-party destinations (website) and SDKs
 * (repositories). Recognition is evidence of a dependency or an outbound
 * destination — not proof that personal data was transmitted.
 *
 * `hq` is the vendor's main establishment as commonly published; it is a hint
 * for transfer questions, not a determination of where data is processed.
 */
export type VendorCategory =
  | 'analytics'
  | 'advertising'
  | 'tag_manager'
  | 'session_replay'
  | 'chat_support'
  | 'ai_service'
  | 'payments'
  | 'error_monitoring'
  | 'crm_marketing'
  | 'social_embed'
  | 'video'
  | 'fonts_cdn'
  | 'consent_management'
  | 'reviews'
  | 'subscriptions'
  | 'attribution';

export interface Vendor {
  id: string;
  name: string;
  /** Terms searched for in privacy policies (lower-case). */
  aliases: string[];
  category: VendorCategory;
  hq: string;
  domains: string[];
  packages: RegExp[];
  inlineSignatures?: RegExp[];
  /** Whether typical integration involves personal data (identifiers, IP, behaviour). */
  personalDataLikely: boolean;
}

export const VENDORS: Vendor[] = [
  { id: 'google-analytics', name: 'Google Analytics', aliases: ['google analytics', 'google'], category: 'analytics', hq: 'US', domains: ['google-analytics.com', 'analytics.google.com'], packages: [/^react-ga4?$/, /^@analytics\/google-analytics$/, /firebase-analytics/, /^com\.google\.firebase:firebase-analytics/, /^FirebaseAnalytics$/, /^firebase_analytics$/], inlineSignatures: [/\bgtag\(\s*['"]config['"]\s*,\s*['"]G-/, /\bga\(\s*['"]create['"]/], personalDataLikely: true },
  { id: 'google-tag-manager', name: 'Google Tag Manager', aliases: ['google tag manager', 'google'], category: 'tag_manager', hq: 'US', domains: ['googletagmanager.com'], packages: [/^react-gtm-module$/, /^@next\/third-parties$/], inlineSignatures: [/googletagmanager\.com\/gtm\.js/], personalDataLikely: true },
  { id: 'google-ads', name: 'Google Ads / DoubleClick', aliases: ['google ads', 'doubleclick', 'google'], category: 'advertising', hq: 'US', domains: ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'], packages: [/google-mobile-ads/, /^com\.google\.android\.gms:play-services-ads/, /^Google-Mobile-Ads-SDK$/], personalDataLikely: true },
  { id: 'meta-pixel', name: 'Meta (Facebook) Pixel / SDK', aliases: ['facebook', 'meta platforms', 'meta pixel', 'meta'], category: 'advertising', hq: 'US', domains: ['connect.facebook.net', 'facebook.com', 'facebook.net'], packages: [/react-native-fbsdk/, /^facebook-sdk/, /^com\.facebook\.android:facebook/, /^FBSDK/, /^facebook-nodejs-business-sdk$/], inlineSignatures: [/\bfbq\(\s*['"]init['"]/], personalDataLikely: true },
  { id: 'tiktok-pixel', name: 'TikTok Pixel', aliases: ['tiktok', 'bytedance'], category: 'advertising', hq: 'SG', domains: ['analytics.tiktok.com'], packages: [/tiktok-business/], inlineSignatures: [/\bttq\.load\(/], personalDataLikely: true },
  { id: 'linkedin-insight', name: 'LinkedIn Insight Tag', aliases: ['linkedin'], category: 'advertising', hq: 'US', domains: ['snap.licdn.com', 'px.ads.linkedin.com'], packages: [], inlineSignatures: [/_linkedin_partner_id/], personalDataLikely: true },
  { id: 'hotjar', name: 'Hotjar', aliases: ['hotjar'], category: 'session_replay', hq: 'MT', domains: ['hotjar.com', 'hotjar.io'], packages: [/^@hotjar\//, /^react-hotjar$/], inlineSignatures: [/\bhjid\s*:/], personalDataLikely: true },
  { id: 'microsoft-clarity', name: 'Microsoft Clarity', aliases: ['clarity', 'microsoft'], category: 'session_replay', hq: 'US', domains: ['clarity.ms'], packages: [/^@microsoft\/clarity$/], personalDataLikely: true },
  { id: 'mixpanel', name: 'Mixpanel', aliases: ['mixpanel'], category: 'analytics', hq: 'US', domains: ['mixpanel.com', 'mxpnl.com'], packages: [/^mixpanel/, /^com\.mixpanel/, /^Mixpanel/], personalDataLikely: true },
  { id: 'segment', name: 'Segment (Twilio)', aliases: ['segment', 'twilio'], category: 'analytics', hq: 'US', domains: ['segment.com', 'segment.io'], packages: [/^@segment\//, /^analytics-node$/, /^com\.segment/], personalDataLikely: true },
  { id: 'amplitude', name: 'Amplitude', aliases: ['amplitude'], category: 'analytics', hq: 'US', domains: ['amplitude.com'], packages: [/^@amplitude\//, /^amplitude-js$/, /^com\.amplitude/], personalDataLikely: true },
  { id: 'posthog', name: 'PostHog', aliases: ['posthog'], category: 'analytics', hq: 'US', domains: ['posthog.com', 'i.posthog.com'], packages: [/^posthog-/], personalDataLikely: true },
  { id: 'appsflyer', name: 'AppsFlyer', aliases: ['appsflyer'], category: 'attribution', hq: 'US', domains: ['appsflyer.com'], packages: [/appsflyer/i], personalDataLikely: true },
  { id: 'adjust', name: 'Adjust', aliases: ['adjust'], category: 'attribution', hq: 'DE', domains: ['adjust.com'], packages: [/^react-native-adjust$/, /^com\.adjust\.sdk/, /^Adjust$/], personalDataLikely: true },
  { id: 'intercom', name: 'Intercom', aliases: ['intercom'], category: 'chat_support', hq: 'US', domains: ['intercom.io', 'intercomcdn.com', 'widget.intercom.io'], packages: [/^@intercom\//, /intercom/i], personalDataLikely: true },
  { id: 'zendesk', name: 'Zendesk', aliases: ['zendesk'], category: 'chat_support', hq: 'US', domains: ['zendesk.com', 'zdassets.com'], packages: [/zendesk/i], personalDataLikely: true },
  { id: 'hubspot', name: 'HubSpot', aliases: ['hubspot'], category: 'crm_marketing', hq: 'US', domains: ['hubspot.com', 'hs-scripts.com', 'hsforms.net', 'hs-analytics.net'], packages: [/^@hubspot\//], personalDataLikely: true },
  { id: 'mailchimp', name: 'Mailchimp (Intuit)', aliases: ['mailchimp', 'intuit'], category: 'crm_marketing', hq: 'US', domains: ['list-manage.com', 'mailchimp.com', 'chimpstatic.com'], packages: [/^@mailchimp\//], personalDataLikely: true },
  { id: 'sentry', name: 'Sentry', aliases: ['sentry', 'functional software'], category: 'error_monitoring', hq: 'US', domains: ['sentry.io', 'sentry-cdn.com'], packages: [/^@sentry\//, /^sentry-sdk$/, /^io\.sentry/, /^Sentry$/, /^sentry_flutter$/], personalDataLikely: true },
  { id: 'stripe', name: 'Stripe', aliases: ['stripe'], category: 'payments', hq: 'US', domains: ['js.stripe.com', 'stripe.com', 'm.stripe.network'], packages: [/^stripe$/, /^@stripe\//, /^com\.stripe/, /^Stripe$/], personalDataLikely: true },
  { id: 'paypal', name: 'PayPal', aliases: ['paypal'], category: 'payments', hq: 'US', domains: ['paypal.com', 'paypalobjects.com'], packages: [/^@paypal\//], personalDataLikely: true },
  { id: 'klarna', name: 'Klarna', aliases: ['klarna'], category: 'payments', hq: 'SE', domains: ['klarna.com', 'klarnacdn.net'], packages: [/klarna/i], personalDataLikely: true },
  { id: 'vipps', name: 'Vipps MobilePay', aliases: ['vipps', 'mobilepay'], category: 'payments', hq: 'NO', domains: ['vipps.no'], packages: [/vipps/i], personalDataLikely: true },
  { id: 'revenuecat', name: 'RevenueCat', aliases: ['revenuecat'], category: 'subscriptions', hq: 'US', domains: ['revenuecat.com'], packages: [/revenuecat/i, /^purchases_flutter$/, /^react-native-purchases$/], personalDataLikely: true },
  { id: 'youtube', name: 'YouTube (Google)', aliases: ['youtube', 'google'], category: 'video', hq: 'US', domains: ['youtube.com', 'youtube-nocookie.com', 'ytimg.com'], packages: [], personalDataLikely: true },
  { id: 'vimeo', name: 'Vimeo', aliases: ['vimeo'], category: 'video', hq: 'US', domains: ['vimeo.com', 'vimeocdn.com'], packages: [], personalDataLikely: true },
  { id: 'google-fonts', name: 'Google Fonts', aliases: ['google fonts', 'google'], category: 'fonts_cdn', hq: 'US', domains: ['fonts.googleapis.com', 'fonts.gstatic.com'], packages: [], personalDataLikely: true },
  { id: 'cloudflare-cdn', name: 'Cloudflare CDN', aliases: ['cloudflare'], category: 'fonts_cdn', hq: 'US', domains: ['cdnjs.cloudflare.com', 'cloudflareinsights.com'], packages: [], personalDataLikely: false },
  { id: 'jsdelivr', name: 'jsDelivr CDN', aliases: ['jsdelivr'], category: 'fonts_cdn', hq: 'PL', domains: ['cdn.jsdelivr.net'], packages: [], personalDataLikely: false },
  { id: 'cookiebot', name: 'Cookiebot (Usercentrics)', aliases: ['cookiebot', 'usercentrics'], category: 'consent_management', hq: 'DE', domains: ['cookiebot.com', 'consent.cookiebot.com'], packages: [], personalDataLikely: false },
  { id: 'onetrust', name: 'OneTrust', aliases: ['onetrust'], category: 'consent_management', hq: 'US', domains: ['onetrust.com', 'cookielaw.org'], packages: [], personalDataLikely: false },
  { id: 'trustpilot', name: 'Trustpilot', aliases: ['trustpilot'], category: 'reviews', hq: 'DK', domains: ['trustpilot.com', 'widget.trustpilot.com'], packages: [], personalDataLikely: true },
  { id: 'openai', name: 'OpenAI', aliases: ['openai', 'chatgpt'], category: 'ai_service', hq: 'US', domains: ['api.openai.com', 'openai.com'], packages: [/^openai$/, /^@openai\//, /^com\.openai/, /^langchain-openai$/, /^@langchain\/openai$/], personalDataLikely: true },
  { id: 'anthropic', name: 'Anthropic', aliases: ['anthropic', 'claude'], category: 'ai_service', hq: 'US', domains: ['api.anthropic.com'], packages: [/^anthropic$/, /^@anthropic-ai\//, /^langchain-anthropic$/], personalDataLikely: true },
  { id: 'google-gemini', name: 'Google Gemini / Vertex AI', aliases: ['gemini', 'vertex ai', 'google'], category: 'ai_service', hq: 'US', domains: ['generativelanguage.googleapis.com', 'aiplatform.googleapis.com'], packages: [/^@google\/generative-ai$/, /^@google\/genai$/, /^google-generativeai$/, /^google-genai$/, /^google-cloud-aiplatform$/], personalDataLikely: true },
  { id: 'mistral', name: 'Mistral AI', aliases: ['mistral'], category: 'ai_service', hq: 'FR', domains: ['api.mistral.ai'], packages: [/^mistralai$/, /^@mistralai\//], personalDataLikely: true },
  { id: 'huggingface', name: 'Hugging Face', aliases: ['hugging face', 'huggingface'], category: 'ai_service', hq: 'US', domains: ['huggingface.co', 'api-inference.huggingface.co'], packages: [/^@huggingface\//, /^huggingface[-_]hub$/, /^transformers$/], personalDataLikely: true },
  { id: 'langchain', name: 'LangChain (framework)', aliases: ['langchain'], category: 'ai_service', hq: 'US', domains: [], packages: [/^langchain$/, /^@langchain\/core$/], personalDataLikely: false },
];

const DOMAIN_INDEX: Array<[string, Vendor]> = VENDORS.flatMap((v) => v.domains.map((d) => [d, v] as [string, Vendor]));

export function vendorForHost(host: string): Vendor | undefined {
  const h = host.toLowerCase().replace(/\.$/, '');
  let best: Vendor | undefined;
  let bestLen = 0;
  for (const [d, v] of DOMAIN_INDEX) {
    if ((h === d || h.endsWith(`.${d}`)) && d.length > bestLen) {
      best = v;
      bestLen = d.length;
    }
  }
  return best;
}

export function vendorForPackage(pkg: string): Vendor | undefined {
  return VENDORS.find((v) => v.packages.some((re) => re.test(pkg)));
}

export function vendorsForInlineScript(script: string): Vendor[] {
  return VENDORS.filter((v) => v.inlineSignatures?.some((re) => re.test(script)));
}

export const EEA_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'NO', 'IS', 'LI',
]);
