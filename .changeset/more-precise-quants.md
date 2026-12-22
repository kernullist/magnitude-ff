---
"@magnitudedev/cli": patch
---

Recommend more precise quants on computers with speed to spare. Where a 4-bit quant of a model is estimated to decode at 20 tokens per second or more, it is now recommended over a 3-bit or 2-bit one, and otherwise a 3-bit one that fast over a 2-bit one. For example, Qwen3.8 27B is recommended at 4 bits instead of 2 on a 24 GB GPU. Slower computers keep the quants they had.
