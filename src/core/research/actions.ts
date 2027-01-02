/**
 * Work-package contract for the future HCG Actions application, and the rules of its approval chain.
 *
 * The Legislator only exports proposals. `executable` is the literal `false`: there is no code path
 * that sends, assigns or runs one. `checkTransition` is the reference check HCG Actions is expected
 * to enforce; The Legislator does not store or advance these states.
 */
import { z } from 'zod';
import { IsoDate, IsoDateTime } from '../schemas/common.ts';
import { canonicalJson, sha256, stableId } from '../util.ts';
import { Citation, RiskLevel, type Dossier, type Instrument } from './schema.ts';

export const ActionStatus = z.enum(['proposed', 'legal_review', 'legally_reviewed', 'founder_approved', 'accepted', 'in_progress', 'evidence_submitted', 'legally_verified', 'rejected', 'withdrawn']);
export type ActionStatus = z.infer<typeof ActionStatus>;

export const ApprovalStage = z.object({
  stage: z.enum(['legal_review', 'founder_approval', 'legal_verification']),
  requiredRole: z.enum(['legal_reviewer', 'founder']),
  status: z.enum(['pending', 'approved', 'rejected']),
  decidedBy: z.string().nullable(),
  decidedAt: IsoDateTime.nullable(),
  reference: z.string().nullable(),
});

export const ActionProposal = z.object({
  schemaVersion: z.literal('legislator.action-proposal/v1'),
  id: z.string(),
  executable: z.literal(false),
  status: ActionStatus,
  source: z.object({
    instrument: z.string(),
    identifier: z.string(),
    requirementId: z.string(),
    standing: z.literal('draft_interpretation'),
    sourceState: z.string(),
    citations: z.array(Citation.extend({ url: z.string(), provisionSha256: z.string() })).min(1),
    /** Hash of requirement, reasoning and quotes. An approval is valid for this interpretation only. */
    interpretationSha256: z.string(),
  }),
  product: z.object({ key: z.string(), name: z.string(), version: z.string(), commit: z.string() }),
  task: z.object({ title: z.string(), description: z.string(), kind: z.string() }),
  risk: z.object({ level: RiskLevel, rationale: z.string() }),
  urgency: z.object({ level: z.enum(['now', 'planned', 'after_decision']), legalDate: IsoDate.nullable(), rationale: z.string() }),
  dependencies: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()).min(1),
  requiredEvidence: z.array(z.string()).min(1),
  responsible: z.object({ role: z.string(), application: z.string(), session: z.null() }),
  approvals: z.array(ApprovalStage).length(3),
  permissions: z.object({ requested: z.array(z.string()), separateAuthorization: z.array(z.string()), prohibited: z.array(z.string()) }),
  verification: z.object({ steps: z.array(z.string()).min(1), verifierRole: z.literal('legal_reviewer') }),
  rollback: z.array(z.string()).min(1),
  uncertainties: z.array(z.string()),
  contentSha256: z.string(),
});
export type ActionProposal = z.infer<typeof ActionProposal>;

export const ActionPackage = z.object({
  schemaVersion: z.literal('legislator.action-package/v1'),
  id: z.string(),
  generatedAt: IsoDateTime,
  executable: z.literal(false),
  notice: z.string(),
  dossier: z.object({ id: z.string(), sha256: z.string() }),
  proposals: z.array(ActionProposal),
  contentSha256: z.string(),
});
export type ActionPackage = z.infer<typeof ActionPackage>;

export const PROHIBITED = [
  'Approving, reviewing or verifying its own work',
  'Adding permissions beyond those approved',
  'Changing the legal interpretation, citations or dates',
  'Production changes, regulatory submissions, external reporting or commercial release without separate authorization',
];

/** Turns gaps into proposals. A requirement whose source could not be relied on never produces an engineering task. */
export function buildActionPackage(dossier: Dossier, instrument: Instrument, developmentApplication: string): ActionPackage {
  const identifier = dossier.sources.find((s) => s.id === instrument.sourceId)?.identifier ?? 'unknown';
  const idOf = (requirementId: string) => stableId('act', dossier.product.key, requirementId);
  // Located evidence still leads to a proposal when a question about it is open.
  const eligible = dossier.items.filter((i) => i.position === 'evidence_gap' || (i.position === 'evidence_located' && !!instrument.requirements.find((r) => r.id === i.requirementId)?.openQuestions.length));
  const included = new Set(eligible.filter((i) => instrument.requirements.find((r) => r.id === i.requirementId)?.action).map((i) => i.requirementId));
  const proposals = eligible.flatMap((item): ActionProposal[] => {
    const req = instrument.requirements.find((r) => r.id === item.requirementId)!;
    const t = req.action;
    if (!t) return [];
    const undecided = item.applicability.status === 'unknown';
    const body = {
      schemaVersion: 'legislator.action-proposal/v1' as const,
      id: idOf(req.id),
      executable: false as const,
      status: 'proposed' as const,
      source: {
        instrument: instrument.title,
        identifier,
        requirementId: req.id,
        standing: 'draft_interpretation' as const,
        sourceState: item.sourceState,
        citations: item.citations.map(({ verbatim: _v, ...c }) => c),
        interpretationSha256: sha256(canonicalJson({ summary: req.summary, citations: req.citations, appliesFrom: item.timing.date, applicability: req.applicability })),
      },
      product: { key: dossier.product.key, name: dossier.product.name, version: dossier.product.version, commit: dossier.product.commit },
      task: { title: t.task, description: t.description, kind: t.kind },
      risk: { level: t.risk, rationale: t.riskRationale },
      urgency: undecided
        ? { level: 'after_decision' as const, legalDate: item.timing.date, rationale: 'A person must first decide whether the requirement applies.' }
        : item.timing.state === 'in_application'
          ? { level: 'now' as const, legalDate: item.timing.date, rationale: `Already in application since ${item.timing.date}.` }
          : { level: 'planned' as const, legalDate: item.timing.date, rationale: `Applies from ${item.timing.date ?? 'a date that is unresolved'}.` },
      dependencies: t.dependsOn.map((d) => `${idOf(d)} (${d})${included.has(d) ? '' : ' — no proposal in this package'}`),
      acceptanceCriteria: t.acceptanceCriteria,
      requiredEvidence: t.requiredEvidence,
      responsible: { role: t.responsible, application: developmentApplication, session: null },
      approvals: [
        { stage: 'legal_review' as const, requiredRole: 'legal_reviewer' as const, status: 'pending' as const, decidedBy: null, decidedAt: null, reference: null },
        { stage: 'founder_approval' as const, requiredRole: 'founder' as const, status: 'pending' as const, decidedBy: null, decidedAt: null, reference: null },
        { stage: 'legal_verification' as const, requiredRole: 'legal_reviewer' as const, status: 'pending' as const, decidedBy: null, decidedAt: null, reference: null },
      ],
      permissions: { requested: t.permissions, separateAuthorization: t.separateAuthorization, prohibited: PROHIBITED },
      verification: { steps: t.verification, verifierRole: 'legal_reviewer' as const },
      rollback: t.rollback,
      uncertainties: item.unresolved,
    };
    return [{ ...body, contentSha256: sha256(canonicalJson(body)) }];
  });
  const pkg = {
    schemaVersion: 'legislator.action-package/v1' as const,
    id: stableId('pkg', dossier.id),
    generatedAt: dossier.generatedAt,
    executable: false as const,
    notice: 'Proposals only. Nothing was sent, assigned or executed. Each one needs legal review and founder approval before HCG Actions may accept it.',
    dossier: { id: dossier.id, sha256: sha256(canonicalJson(dossier)) },
    proposals,
  };
  return ActionPackage.parse({ ...pkg, contentSha256: sha256(canonicalJson(pkg)) });
}

// ------------------------------------------------------------------ approval chain
export interface ActionActor {
  id: string;
  kind: 'person' | 'service' | 'agent';
  role: 'legal_reviewer' | 'founder' | 'hcg_actions' | 'engineering' | 'legislator';
}

/** Facts recorded so far about one action. */
export interface ActionRecord {
  status: ActionStatus;
  interpretationSha256: string;
  approvedInterpretationSha256: string | null;
  approvedPermissions: string[];
  legallyReviewedBy: string | null;
  approvedBy: string | null;
  executedBy: string | null;
}

export interface TransitionRequest {
  to: ActionStatus;
  actor: ActionActor;
  /** Permissions the executor wants to use. */
  permissions?: string[];
  evidence?: string[];
}

const CHAIN: Record<string, { from: ActionStatus[]; role: ActionActor['role'][]; person: boolean }> = {
  legal_review: { from: ['proposed'], role: ['legal_reviewer'], person: true },
  legally_reviewed: { from: ['legal_review'], role: ['legal_reviewer'], person: true },
  founder_approved: { from: ['legally_reviewed'], role: ['founder'], person: true },
  accepted: { from: ['founder_approved'], role: ['hcg_actions'], person: false },
  in_progress: { from: ['accepted'], role: ['engineering'], person: false },
  evidence_submitted: { from: ['in_progress'], role: ['engineering'], person: false },
  legally_verified: { from: ['evidence_submitted'], role: ['legal_reviewer'], person: true },
  rejected: { from: ['legal_review', 'legally_reviewed', 'evidence_submitted'], role: ['legal_reviewer', 'founder'], person: true },
  withdrawn: { from: ['proposed', 'legal_review', 'legally_reviewed', 'founder_approved', 'accepted', 'in_progress'], role: ['founder'], person: true },
};

/** Returns every reason a transition must be refused; an empty list means it is allowed. */
export function checkTransition(record: ActionRecord, req: TransitionRequest): string[] {
  const step = CHAIN[req.to];
  if (!step) return [`"${req.to}" cannot be entered by a transition`];
  const reasons: string[] = [];
  if (!step.from.includes(record.status)) reasons.push(`"${req.to}" cannot follow "${record.status}"`);
  if (!step.role.includes(req.actor.role)) reasons.push(`role "${req.actor.role}" may not move an action to "${req.to}"`);
  if (step.person && req.actor.kind !== 'person') reasons.push(`"${req.to}" needs a decision by a person`);
  const afterApproval = ['accepted', 'in_progress', 'evidence_submitted', 'legally_verified'].includes(req.to);
  if (afterApproval && record.approvedInterpretationSha256 !== record.interpretationSha256) reasons.push('the legal interpretation changed after approval; it needs a new legal review');
  const extra = (req.permissions ?? []).filter((p) => !record.approvedPermissions.includes(p));
  if (extra.length) reasons.push(`permissions were not approved: ${extra.join(', ')}`);
  if (req.to === 'evidence_submitted' && !req.evidence?.length) reasons.push('no evidence was supplied');
  if (req.to === 'legally_verified' && req.actor.id === record.executedBy) reasons.push('the executor may not verify its own work');
  if (req.to === 'in_progress' && [record.legallyReviewedBy, record.approvedBy].includes(req.actor.id)) reasons.push('a person who reviewed or approved the action may not execute it');
  return reasons;
}
