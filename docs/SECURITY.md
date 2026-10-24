# Ateevibes Security Advisory & Credential Rotation Checklist

**Classification**: Confidential Operational Checklist  
**Target Repository**: \`Ateevibes_Website_backend\` & \`Ateevibes_Website\`  
**Context**: Remediation of credentials committed or documented in public repositories prior to launch.

---

## 1. Security Disclosure: Historical Git History

> [!WARNING]
> Both \`Ateevibes_Website\` and \`Ateevibes_Website_backend\` repositories are public. Commits in git history (including initial repository creation commit \`163d3a1\` and documentation commit \`95f88ce\`) previously contained default passwords, example JWT secrets, and test database connection strings. While current working trees and source files have been scrubbed and replaced with placeholders, **old values persist permanently in git history unless rewritten with `git filter-repo` / BFG**.

---

## 2. Immediate Production Rotation Checklist for Repository Owner

The owner/lead operator must execute the following rotations before opening the production deployment:

### 1. Change Admin & Staff Passwords
- [ ] Log in as Super Admin (`OWNER`) via the Admin Command Center.
- [ ] If the account was initialized using a default or development password, immediately navigate to `/settings` or run:
  ```bash
  ADMIN_EMAIL="owner@ateevibes.com" ADMIN_PASSWORD="<unique-new-password-min-14-chars>" npm --workspace=apps/api run bootstrap:admin
  ```
- [ ] Ensure the new password is at least 14 characters long, contains uppercase, lowercase, numbers, and symbols, and does not match any previous default.

### 2. Generate and Set Fresh Production JWT Secrets
- [ ] Generate a secure 64-character random string for `JWT_SECRET`:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] Generate a second, distinct 64-character random string for `JWT_REFRESH_SECRET`:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] Generate a third distinct 64-character random string for `ORDER_TOKEN_SECRET`:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] Set these three distinct secrets in the production hosting provider environment variables (e.g., Render, Railway, AWS ECS).
- [ ] *Security Effect*: Updating `JWT_SECRET` and `JWT_REFRESH_SECRET` instantly invalidates and revokes all previously issued customer and staff access and refresh tokens.

### 3. Rotate Razorpay Production API Keys & Webhooks
- [ ] Navigate to the [Razorpay Merchant Dashboard](https://dashboard.razorpay.com).
- [ ] Go to **Settings -> API Keys**.
- [ ] If any live or test key was ever added to a local `.env` or shared during development, click **Regenerate Key**.
- [ ] Set the fresh `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in your hosting provider's environment variables.
- [ ] Go to **Settings -> Webhooks** and regenerate the webhook secret. Set `RAZORPAY_WEBHOOK_SECRET` in the backend environment.

### 4. Database User Credentials
- [ ] Change the production PostgreSQL user password on your cloud database instance.
- [ ] Update `DATABASE_URL` with the new credentials. Never commit `.env` containing production database connection strings.

---

## 3. Audited Git Commit Findings (Historical Artifacts)

The following historical commits previously introduced or referenced credentials in git history (reported without quoting raw values):

1. **Backend Monorepo**:
   - Commit `163d3a1` (*feat: initialize Ateevibes e-commerce platform backend, admin dashboard, and shared packages*):
     - `apps/api/prisma/seed.ts`: Contained hardcoded admin bcrypt hash and plaintext fallback password.
     - `apps/api/prisma/bootstrap-admin.ts`: Contained default password fallback.
     - `apps/api/src/modules/auth/auth.service.ts`: Contained mock mode equality check against default password.
     - `apps/admin/src/pages/LoginPage.tsx`: Prefilled default credentials in form state.
     - `apps/api/.env.example` & `README.md`: Contained example JWT secret string.

2. **Frontend Storefront**:
   - Commit `95f88ce` (*docs(g): production integration guide*):
     - `README.md`: Documented example customer and admin credentials in plain text.

---

## 4. Architectural Defenses Implemented in Current Release

1. **Refusal to Run on Weak / Blocked Defaults**:
   `bootstrap-admin.ts` and `seed.ts` compute SHA-256 fingerprints of all input passwords and compare against a cryptographic blocklist of 9 known defaults. In production, startups and seed operations abort with an error if passwords are under 14 characters or match the blocklist.
2. **Mandatory 32-Character Distinct Secrets**:
   `apps/api/src/config/required-env.ts` enforces that `JWT_SECRET` and `JWT_REFRESH_SECRET` must each be at least 32 characters in length and must not equal each other.
3. **Fail-Closed Production Mock Protection**:
   In `apps/api/src/common/mock-mode.ts`, `isAuthFallbackEnabled` and `isPaymentSimulationEnabled` return `false` unconditionally whenever `NODE_ENV === 'production'`.
