# StoreFront — AWS Staging Preparation Artifacts (Non-Provisioning)

> **COST PROTECTION RULE (`OD-13`, `DOC-09` §3):** All files in this directory are **design and policy templates only**. Zero AWS resources, accounts, credentials, secrets, or paid services have been provisioned. Explicit Project Owner approval is required before executing any provisioning step (Phase 3/7).

## Included Artifacts

| File | Purpose |
|---|---|
| `iam-oidc-trust-policy.json` | GitHub Actions OIDC trust policy restricted to `repo:deepanshu6s/Storefront:ref:refs/heads/master` |
| `iam-deploy-policy.json` | Least-privilege deployment permissions for SSM `send-command` (no wildcard `*` admin) |
| `iam-ec2-instance-profile.json` | EC2 runtime role policy (`SSM`, `ssm:GetParametersByPath`, S3 `quarantine/*` & `published/*` for Phase 3) |
| `s3-bucket-policy-template.json` | Private S3 bucket policy enforcing TLS + CloudFront OAC `published/*` read only (`OD-06`) |
| `s3-cors-policy.json` | Exact-origin direct-to-S3 Presigned POST CORS policy |
| `security-groups-and-rds.yaml` | EC2/RDS Security Group spec, RDS TLS (`global-bundle.pem`), pool caps, and AWS Budgets guard |
| `ssm-parameter-manifest.yaml` | Parameter Store **names only** (zero secret values) |
| `docker-compose.prod.draft.yml` | Single-EC2 portfolio topology draft (Nginx, API as `app_user`, Worker, Redis `256mb`) |
| `nginx-edge.conf.draft` | Reverse-proxy TLS, `X-Forwarded-*` (matching `TRUST_PROXY=1`), and webhook `proxy_buffering off` draft |

## Offline Validation

All JSON policies can be syntax-checked offline with:

```bash
node -e "for (const f of ['iam-oidc-trust-policy.json','iam-deploy-policy.json','iam-ec2-instance-profile.json','s3-bucket-policy-template.json','s3-cors-policy.json']) { JSON.parse(require('fs').readFileSync('docs/aws-staging-prep/' + f, 'utf8')); console.log('VALID:', f); }"
```

## Cost Guard Checklist (Before Any Future Provisioning)

- [ ] Project Owner explicitly approves staging/prod spend.
- [ ] AWS Budgets alert configured at `$5–$10/mo` with email notification.
- [ ] No NAT Gateway provisioned (saves ~$32/mo baseline).
- [ ] Single-EC2 documented as cost-controlled portfolio deployment (not HA).
- [ ] `MIGRATION_DATABASE_URL` (`migrator`) kept strictly separate from runtime `DATABASE_URL` (`app_user`).
