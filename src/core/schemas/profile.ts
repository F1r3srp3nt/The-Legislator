import { z } from 'zod';
import { Tri, JurisdictionCode } from './common.ts';

export const PROFILE_SCHEMA_VERSION = 'legislator.profile/v1';

export const ProductType = z.enum([
  'website',
  'web_app',
  'ios_app',
  'android_app',
  'desktop_app',
  'macos_app',
  'api',
  'backend_service',
  'iot',
]);

export const BillingProvider = z.enum(['stripe', 'apple_app_store', 'google_play', 'paddle', 'adyen', 'klarna', 'vipps', 'other']);

export const Provider = z.object({
  name: z.string().min(1),
  role: z.enum(['processor', 'controller', 'joint_controller', 'sub_processor', 'unknown']).default('unknown'),
  country: z.string().default('unknown'),
  purposes: z.array(z.string()).default([]),
  dataCategories: z.array(z.string()).default([]),
});

export const ProductProfile = z.object({
  schemaVersion: z.literal(PROFILE_SCHEMA_VERSION).default(PROFILE_SCHEMA_VERSION),
  operator: z
    .object({
      name: z.string().default(''),
      establishedIn: z.array(JurisdictionCode).default([]),
      establishmentKnown: z.boolean().default(false),
    })
    .default({ name: '', establishedIn: [], establishmentKnown: false }),
  markets: z
    .object({
      served: z.array(JurisdictionCode).default([]),
      /** `complete` = the list is exhaustive; `partial`/`unknown` keep absence uncertain. */
      completeness: z.enum(['complete', 'partial', 'unknown']).default('unknown'),
    })
    .default({ served: [], completeness: 'unknown' }),
  audiences: z
    .object({
      consumers: Tri.default('unknown'),
      businesses: Tri.default('unknown'),
      minors: Tri.default('unknown'),
      under13: Tri.default('unknown'),
    })
    .default({ consumers: 'unknown', businesses: 'unknown', minors: 'unknown', under13: 'unknown' }),
  productTypes: z.array(ProductType).default([]),
  personalData: z
    .object({
      processes: Tri.default('unknown'),
      categories: z.array(z.string()).default([]),
      purposes: z.array(z.string()).default([]),
      sensitiveCategories: Tri.default('unknown'),
      sellsOrShares: Tri.default('unknown'),
      accounts: Tri.default('unknown'),
    })
    .default({ processes: 'unknown', categories: [], purposes: [], sensitiveCategories: 'unknown', sellsOrShares: 'unknown', accounts: 'unknown' }),
  providers: z.array(Provider).default([]),
  transfers: z
    .object({
      outsideEEA: Tri.default('unknown'),
      destinations: z.array(z.string()).default([]),
      mechanisms: z.array(z.string()).default([]),
    })
    .default({ outsideEEA: 'unknown', destinations: [], mechanisms: [] }),
  ai: z
    .object({
      usesAI: Tri.default('unknown'),
      chatbot: Tri.default('unknown'),
      companionChatbot: Tri.default('unknown'),
      generatesSyntheticContent: Tri.default('unknown'),
      emotionRecognitionOrBiometricCategorisation: Tri.default('unknown'),
      providers: z.array(z.string()).default([]),
    })
    .default({
      usesAI: 'unknown',
      chatbot: 'unknown',
      companionChatbot: 'unknown',
      generatesSyntheticContent: 'unknown',
      emotionRecognitionOrBiometricCategorisation: 'unknown',
      providers: [],
    }),
  commerce: z
    .object({
      payments: Tri.default('unknown'),
      subscriptions: Tri.default('unknown'),
      autoRenewal: Tri.default('unknown'),
      freeTrials: Tri.default('unknown'),
      billingProviders: z.array(BillingProvider).default([]),
    })
    .default({ payments: 'unknown', subscriptions: 'unknown', autoRenewal: 'unknown', freeTrials: 'unknown', billingProviders: [] }),
  reviews: z
    .object({
      displaysReviewsOrTestimonials: Tri.default('unknown'),
      incentivizedReviews: Tri.default('unknown'),
    })
    .default({ displaysReviewsOrTestimonials: 'unknown', incentivizedReviews: 'unknown' }),
  thresholds: z
    .object({
      /** Cal. Civ. Code §1798.140(d) "business" thresholds. */
      ccpaBusiness: Tri.default('unknown'),
    })
    .default({ ccpaBusiness: 'unknown' }),
  standards: z.array(z.string()).default([]),
  contractual: z.array(z.string()).default([]),
});
export type ProductProfile = z.infer<typeof ProductProfile>;

/** System inventory: components and the relationships between them. */
export const ComponentKind = z.enum([
  'website',
  'native_app',
  'api',
  'identity_provider',
  'database',
  'storage',
  'payment_service',
  'external_vendor',
  'ai_model',
  'other',
]);
export const Component = z.object({
  id: z.string(),
  kind: ComponentKind,
  name: z.string().min(1),
  environment: z.enum(['production', 'staging', 'test', 'development', 'unknown']).default('unknown'),
  location: z.string().default(''),
  notes: z.string().default(''),
});
export type Component = z.infer<typeof Component>;
export const ComponentLink = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  relation: z.enum(['calls', 'stores_in', 'authenticates_with', 'pays_through', 'sends_data_to', 'embeds', 'other']),
  dataCategories: z.array(z.string()).default([]),
});
export type ComponentLink = z.infer<typeof ComponentLink>;

export function parseProfile(input: unknown): ProductProfile {
  return ProductProfile.parse(input ?? {});
}
