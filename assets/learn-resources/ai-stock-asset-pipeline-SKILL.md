---
name: ai-stock-asset-pipeline
description: Plan and run a rights-aware AI image production workflow for stock marketplaces, including generation, upscaling, metadata, browser-assisted contributor preparation, and review gates. Use when creating stock imagery with AI; do not promise earnings or automate final submission without explicit review.
---

# AI stock asset pipeline

Help the user produce a small, differentiated portfolio of commercially useful AI images. Treat revenue as uncertain; never describe the system as a guaranteed or passive money printer.

## Choose an image route

- If a suitable local image model and GPU are available, generate locally and record model/version, prompt, seed, and settings.
- Otherwise use a cloud image service whose terms permit stock licensing; track usage/credits and protect API keys.
- If the user has no API key or wants to avoid API billing, use an authorized browser session with a web image generator they can access. Browser use may still be subject to that service's plan limits or subscription; do not imply it is free.
- For InfiniBot Browser Relay, use the user's own paired Chrome. The user signs in directly. Existing tabs require sharing with **Grant current tab**; cookies and passwords remain in Chrome. Do not request credentials in chat.

## Produce assets in reviewable batches

1. Pick a buyer/use-case niche and define a brief with subject, context, composition, copy space, aspect ratio, and distinct concepts. Avoid prompts that call for protected brands, characters, artists, identifiable people, or private property unless the rights are documented.
2. Generate a bounded contact sheet or batch. Keep source prompts and model provenance with each candidate. Stop if the user asks, a service limit is reached, quality drops, or the batch is ready for review.
3. Curate for commercial usefulness and distinct concepts. Remove near duplicates; changing only color, crop, filter, rotation, or minor styling does not make a meaningfully new asset.
4. Upscale only selected images with a suitable upscaler. Preserve the original, avoid invented detail, and inspect at full size for seams, text gibberish, anatomy errors, repeated textures, halos, and compression artifacts. Do not upscale a weak image into a larger weak image.
5. Draft a truthful title, relevant ordered keywords, and category from visible content and intended use. Remove unsupported claims and irrelevant search terms. Keep each asset's metadata specific to that asset.
6. Prepare files and metadata for the contributor portal. Browser automation may upload and fill fields only in the user's authorized signed-in session. Mark **Created using generative AI tools** accurately for generated content. If relevant, apply the fictional people/property declaration and attach required releases.
7. Present a reviewable batch with thumbnails, titles, keywords, AI label state, and any rights or quality flags. The account owner checks each item and performs the final submit action. Do not run unattended submission loops, bypass platform controls, or fabricate metadata.
8. Record portal status, acceptance/refusal reasons, and later performance. Use those observations to improve the next concept batch, not to flood the portal with minor variants.

## InfiniBot role

InfiniBot can coordinate the chosen local/cloud/browser generation route, track assets and metadata, and use Browser Relay to operate the user's shared Chrome tab visibly. Browser Relay acts through Chrome; the user remains signed in and credentials stay in the browser. Explain setup or current support from InfiniBot's live expert knowledge when needed. Do not assume a connection exists; connect it only when the user wants browser control. Cloud workspaces do not have the user's Chrome extension relay or local GPU models.

## Stop and review behavior

Repeat generation → curation → upscale → metadata → staged portal review while the user wants more batches. Check for a stop request between batches and stop immediately. Keep final submission and other account-changing actions behind the account owner's deliberate review and action. Do not claim sales, acceptance, or profitability until observed in the contributor account.
