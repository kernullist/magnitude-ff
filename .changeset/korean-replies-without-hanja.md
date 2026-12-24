---
"@magnitudedev/cli": patch
---

Replies in Korean no longer drift into Chinese characters or Japanese kana. In a chat with the standard instructions that is held in Korean, the model is kept from writing them in its answers, not only asked. Its reasoning is not restricted. This is off as soon as you may want them: when you write some, mention a language or task that uses them, attach a picture, or show a document or window that holds them. English words can still slip in.

The inference API's chat completions accept `suppress_scripts` (`"han"`, `"kana"`) to keep them out of any answer.
