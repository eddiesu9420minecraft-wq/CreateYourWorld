> **DRAFT — pending human review (version 0.1.0-draft)**
> This document is a draft. **It is not legal advice and it is not in effect.** It takes effect only after the Owner
> approves and publishes it, ideally after review by a lawyer. No AI may declare it effective. Every 【待填寫：…】
> placeholder and every 待人工確認 item must be resolved first.

# CYW Developer Agreement (CE)

Effective date: 【待填寫：effective date】
Operator: 【待填寫：operator name】

This agreement applies to anyone who applies for developer status in the CYW Developer Center and publishes third-party
software through CYW-CE ("Developer"). Developers are also bound by the Terms of Service, the Publishing Policy, the
Community Guidelines and the Privacy Policy. The Developer Center is **not live yet** (待人工確認: launch date).

## 1. Eligibility
1.1 A CYW account with a verified email, and acceptance of this agreement and the Publishing Policy, each ticked
separately in the app (never by a CLI `--yes` or an AI agent).
1.2 Choose a **namespace** (`[a-z0-9-]{3,32}`, permanent). Official product names, `pikara`, `cyw`, `cyws`,
`createyourworld*`, `official`, `runx*` and similar are reserved.
1.3 Do not impersonate us, another developer or any organisation.

## 2. Identity, ownership and signatures are three separate things
2.1 **Account verification**: email verification only shows you receive mail at that address.
2.2 **Repository ownership**: through a linked GitHub account with admin or maintain permission on the repository, or a
`.cyw-ce/owner.json` file on the default branch.
2.3 **File signatures**: your minisign public key must be approved by review, and every published file needs a
`.minisig` made with the matching private key. A key change goes back to review and cannot be used until approved.
2.4 **You keep your private key safe.** If it leaks, replace the key in the Developer Center and tell us at once; we may
suspend affected versions.

## 3. Your responsibilities
3.1 You are fully responsible for the software you publish: function, security, quality, updates, user support, and
its own data collection and privacy policy.
3.2 You warrant you have the right to publish the software and all its components and comply with their licences. The
declared licence must be on the SPDX allow-list (待人工確認: the list).
3.3 You must not publish malware or anything against the Publishing Policy.
3.4 If your software collects user data, disclose it clearly on its page and link its privacy policy.
3.5 You must offer a private way to report security issues (`security.private_reports`) and handle reports in a
reasonable time.
3.6 User data you receive through feedback on your board (including environment data and attachments) may be used only
to handle that feedback, never for other purposes or made public. You are responsible for your own handling of it.

## 4. Licence to us
You grant us a free, non-exclusive, worldwide licence, as needed to run CE, to display your software's name,
description, icon and metadata, include version information in the signed CE index, and let users download your files
from your GitHub release. **We do not re-host your release files**: they are always downloaded from
`https://github.com/<repo>/releases/download/...` and checked against the SHA-256, the GitHub digest and your signature.

## 5. Review, unlisting and suspension
5.1 Every listing and update is reviewed by a `ce_reviewer`; reviewers cannot review their own software.
5.2 Approval is not a guarantee or endorsement.
5.3 If you break this agreement or the Publishing Policy we may reject, unlist, suspend versions, revoke keys or disable
your developer status. Appeals follow section 6 of the Terms of Service.
5.4 In a security emergency we may unlist first and notify you afterwards.

## 6. Download statistics
You can see your software's anonymous download totals. They come only from users who turned on "Share anonymous
download counts" and contain nothing that identifies a person.

## 7. Termination
You may unlist software or end your developer status at any time. A sole owner must transfer or unlist before deleting
the account. Afterwards we stop offering your software in the index; copies users already installed are not affected.

## 8. Liability and governing law
As in sections 9 and 11 of the Terms of Service; rights that cannot be limited by law are not limited.
