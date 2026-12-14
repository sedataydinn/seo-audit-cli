# Contributing

Use Node.js 22.12 or later. Run `npm ci --ignore-scripts`, make a focused
change, and run `npm run check:release` before submitting a pull request.
Add synthetic regression tests for behavior changes. Tests must not depend on
live websites, credentials, databases, or paid services.

Keep crawling bounded and preserve robots handling, DNS pinning, redirect
validation, and incomplete-coverage reporting. Add only free, open-source
dependencies with verified notices. Never submit customer data, credentials,
environment files, or proprietary code. Contributions are provided under the
project's MIT license. Report security issues privately as described in
SECURITY.md.
