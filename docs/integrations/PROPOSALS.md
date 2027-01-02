# Integration proposals

Status (2026-12-26): **proposals only.** Nothing below is connected and no other HCG repository was changed.

## Rules for every integration

- **Optional.** The Legislator works without it, and the other product works without The Legislator.
- **Scoped.** It gets the smallest permission it needs, for one organisation.
- **Versioned.** Data crosses only in a named JSON schema. A breaking change gets a new version.
- **Observation only.** The Legislator reports what it checked, what it found and what it did not
  check. It never approves, publishes, blocks or reverses a release. The release authority of the
  responsible application decides, and may decide against the observation.

## Shared contract: `legislator.observation-summary/v1` (proposed, not implemented)

| Field | Content |
|---|---|
| `subject` | Product ID, build reference, commit and, where known, the SHA-256 of the artifact |
| `assessment` | Assessment ID, time, environment, runner kind |
| `coverage` | Passed, failed, inconclusive, **not tested**, not applicable |
| `findings` | Counts by severity and by **standing**: verified requirement, guidance, draft, unverified source |
| `rules` | Rule pack versions and their content hashes |
| `report` | Link to the full report and its SHA-256. No evidence content is included. |
| `authority` | Fixed text: an observation, not an approval |

Consumers can use today's API for the same facts:
`GET /api/v1/products/:id/release-gate?ref=&commit=` and the signed `assessment.completed` webhook.

## Proposals

| System | Use | Direction | Needed first |
|---|---|---|---|
| **HCG Connect** | Sign-in and permissions, see [HCG-IDENTITY.md](HCG-IDENTITY.md) | Legislator asks Connect | Published issuer, product and client registration |
| **HCG Store** | Attach the summary to a release as supporting evidence. A person still approves. The Store's release passport already keeps build facts apart from approval; the summary belongs with the facts and never in the approval part. | Store reads, or a person attaches | A service identity for the Store; agreement on the evidence field |
| **HCG Legal Centre** | Own the formal decision on a dossier, see [RESEARCH.md](../RESEARCH.md#boundary-with-hcg-legal-centre). Also: check which published version of a legal document is in force, and whether a product links to it. The Legislator reads document versions and hashes. It does not write or approve legal text. | Legislator reads | A published, deployed read interface |
| **HCG Actions** | Receive proposed work packages and run the approval chain. See [RESEARCH.md](../RESEARCH.md#contract-for-hcg-actions). | A person hands over an exported file | The application does not exist yet; an owner and the approval roles |
| **HCG Launcher** | Show "last assessed" and open The Legislator at that report | Launcher reads | No Launcher repository or contract was found. The owner needs to name one. |
| **HCG Agent Connect / Future Agents** | An agent may *request* an assessment or *draft* a remediation note, marked as a suggestion for a person. It may not record legal reviews, change rules, acknowledge findings or change gate policy. | Agent calls the Legislator API with its own limited identity | An agent identity from HCG Connect; approval of this permission list |

## Suggested order

1. HCG Connect, because every other caller needs an identity.
2. HCG Store, which has the clearest use.
3. HCG Legal Centre.
4. HCG Launcher and agents, once they have contracts.
