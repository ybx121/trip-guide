# Rules for AI agents

## Where to edit
- Itinerary text/images → content/<trip>/sections/*.md, content/<trip>/images/
- Planned budget → content/<trip>/budget.yaml
- Trip metadata / default fonts / tab order → content/<trip>/trip.yaml
- New trip / day / section → `npm run new -- …` (never hand-copy files)
- Section skeletons → templates/ (only when asked to change the template itself)
- Fonts, sizes, colors → theme/tokens.css (prefer tokens & utility classes)
- Print/PDF look → theme/print.css
- App behavior → src/ (only when explicitly asked)

## Never
- NEVER create, modify, or delete anything under annotations/ (ink & ledger are user data).
- NEVER change or reuse an existing block ID ({#...}) or a section `id:`.
- NEVER put passport numbers, booking codes, or personal phone numbers in content/.
- NEVER add font files other than the configured OFL fonts.

## Always
- Keep the template structure (summary → 上午/下午/晚上 → 住宿 → 当日预算 → notes) unless told otherwise.
- New headings/containers need an ID: run `npm run check -- --fix`.
- Run `npm run check` before finishing; fix all errors.
- Use component syntax from docs/content-syntax.md; styling via .c-* .fs-* .hl-* .f-sans/.f-song/.f-kai.
