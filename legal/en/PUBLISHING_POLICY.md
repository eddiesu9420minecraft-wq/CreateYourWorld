> **DRAFT — pending human review (version 0.1.0-draft)**
> This document is a draft. **It is not legal advice and it is not in effect.** It takes effect only after the Owner
> approves and publishes it, ideally after review by a lawyer. No AI may declare it effective. Every 【待填寫：…】
> placeholder and every 待人工確認 item must be resolved first.

# CYW-CE Publishing Policy

Applies to all software and updates submitted to the CE index through the CYW Developer Center. CE publishing is
**not live yet**.

## 1. Technical requirements
1. Files must be GitHub release assets: `https://github.com/<repo>/releases/download/<tag>/<name>`.
2. Give each asset's SHA-256; the server checks the file exists and that GitHub's digest matches.
3. Each asset needs a `.minisig` signed with your **approved** minisign key.
4. The CE index is signed with the CE root key and its sequence number only grows (rollback protection). The client
   rejects a bad signature or a lower sequence.
5. The licence must be on the SPDX allow-list (待人工確認: the list).

## 2. Content requirements
1. Name, description and screenshots must truthfully reflect what the software does.
2. No reserved names, and no names or icons that suggest official status or another developer.
3. Disclose which services the software connects to, what data it collects, whether it contains ads or paid content,
   and whether it needs administrator rights.
4. Provide a private way to report security issues.

## 3. Not allowed
1. Malware, spyware, ransomware, cryptominers, backdoors, rootkits.
2. Undisclosed data collection or transmission, or collecting personal data unrelated to the function.
3. Evading or disabling antivirus or OS security, or changing system settings without consent.
4. Content that infringes intellectual property, is illegal or breaks the Community Guidelines.
5. Installers that download and run unsigned code after installation (待人工確認: whether allowed and how disclosed).
6. Using someone else's signature or submitting someone else's work.

## 4. Review
1. Submission → `pending_review` → approved or rejected with reasons.
2. Updates are reviewed too.
3. Reviewers cannot review their own software.
4. Approval **does not** guarantee safety or quality.

## 5. Unlisting
Software or specific versions may be unlisted for: breaking this policy, a leaked signing key, confirmed or strongly
suspected malware, legal requirements, or the developer's request. In emergencies we unlist first and notify after.
Appeals follow section 6 of the Terms of Service.

## 6. Download statistics
Software pages may show anonymous download counts, counted only from users who opted in (off by default); see section
2.5 of the Privacy Policy.
