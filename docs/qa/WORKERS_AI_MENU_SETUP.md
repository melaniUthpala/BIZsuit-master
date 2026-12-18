# Cloudflare Workers AI menu scanning setup

The menu-photo scanner uses the Cloudflare Workers AI model `@cf/meta/llama-3.2-11b-vision-instruct` through the Worker's `AI` binding. The model is currently documented by Cloudflare as available for vision tasks, but its first use requires accepting Meta's License and Acceptable Use Policy in the Cloudflare account.

This is an account-owner action. BIZsuit does not silently accept legal terms from application code. The owner must sign in to the correct Cloudflare account and accept the model terms once before menu extraction will work. Use Cloudflare's official model instructions: https://developers.cloudflare.com/workers-ai/models/llama-3.2-11b-vision-instruct/ (the first model request must be `prompt: "agree"`).

After acceptance, deploy the staging Worker and verify a clear JPEG/PNG/WEBP menu image through More → Scan menu photo. If the API returns `AI_LICENSE_REQUIRED`, the account acceptance is still missing. If it returns `AI_MODEL_UNAVAILABLE`, verify the model remains enabled for the account. Other image/model failures return a safe generic error and trace ID is logged server-side.

Do not put Cloudflare API tokens, JWT secrets or account credentials in this file, source control, or APK.
