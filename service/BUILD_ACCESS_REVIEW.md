# Pica approved build access

All resources below are restricted to Google Cloud project `pica-510404`.
Region: `us-east1`. The approved initial setup spending limit remains $20.

| Resource or identity | Proposed change |
| --- | --- |
| Artifact Registry repository `pica` | Create a private Docker image repository. |
| Storage bucket `pica-510404-pica-build-source` | Create private build-source storage with uniform access and public access prevention. |
| `pica-build@pica-510404.iam.gserviceaccount.com` | Create a build service account. |
| `pica-managed-ai@pica-510404.iam.gserviceaccount.com` | Create a runtime service account, initially without additional roles. |
| `pica-migrations@pica-510404.iam.gserviceaccount.com` | Create a migration service account, initially without additional roles. |

Grant only the following roles to the new **build** service account:

- `roles/artifactregistry.writer` on repository `pica` in `us-east1`.
- `roles/storage.objectViewer` on bucket `pica-510404-pica-build-source`.
- `roles/logging.logWriter` on project `pica-510404`.

These permissions let the automated build read the approved service source,
write its resulting image, and write build logs. The build identity receives no
provider-secret or database access. No service-account keys are created and no
resource is made public. Runtime secret access and public application invocation
are separate later steps.

The user explicitly approved this scope with "Okay proceed" after reviewing the
resources and permissions. The resources and grants were then created successfully.
No downloadable service-account keys were created.
