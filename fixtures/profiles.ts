import type { ProductProfile } from '../src/core/schemas/profile.ts';
import { parseProfile } from '../src/core/schemas/profile.ts';

/** A consumer notes app offered in Norway, the EU and California. */
export const demoProfile = (): ProductProfile =>
  parseProfile({
    operator: { name: 'Acme Notes AS (synthetic)', establishedIn: ['NO'], establishmentKnown: true },
    markets: { served: ['NO', 'EU', 'US-CA'], completeness: 'complete' },
    audiences: { consumers: 'yes', businesses: 'no', minors: 'no', under13: 'no' },
    productTypes: ['website', 'web_app', 'ios_app', 'android_app'],
    personalData: { processes: 'yes', categories: ['contact', 'payment'], purposes: ['service', 'billing'], sensitiveCategories: 'no', sellsOrShares: 'no', accounts: 'yes' },
    providers: [{ name: 'Stripe', role: 'processor', country: 'US' }],
    transfers: { outsideEEA: 'yes', destinations: ['US'] },
    ai: { usesAI: 'yes', chatbot: 'yes', companionChatbot: 'no', generatesSyntheticContent: 'no', emotionRecognitionOrBiometricCategorisation: 'no' },
    commerce: { payments: 'yes', subscriptions: 'yes', autoRenewal: 'yes', freeTrials: 'yes', billingProviders: ['stripe', 'apple_app_store'] },
    reviews: { displaysReviewsOrTestimonials: 'yes', incentivizedReviews: 'no' },
    // Deliberately unknown: produces a focused question for CCPA applicability.
    thresholds: { ccpaBusiness: 'unknown' },
  });

/** Norway-only product with an AI chatbot: EU-only and US rules must not apply. */
export const norwayOnlyProfile = (): ProductProfile =>
  parseProfile({
    operator: { name: 'Fjord Chat AS (synthetic)', establishedIn: ['NO'], establishmentKnown: true },
    markets: { served: ['NO'], completeness: 'complete' },
    audiences: { consumers: 'yes', minors: 'no', under13: 'no' },
    productTypes: ['website'],
    personalData: { processes: 'yes', accounts: 'yes' },
    ai: { usesAI: 'yes', chatbot: 'yes', companionChatbot: 'yes', generatesSyntheticContent: 'no' },
    commerce: { payments: 'no', subscriptions: 'no', autoRenewal: 'no', freeTrials: 'no' },
    reviews: { displaysReviewsOrTestimonials: 'no' },
  });

/** Almost nothing known: everything must stay unknown, never silently not-applicable. */
export const unknownProfile = (): ProductProfile => parseProfile({});
