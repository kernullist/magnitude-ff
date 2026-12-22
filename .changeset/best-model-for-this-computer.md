---
"@magnitudedev/cli": patch
---

Download and load the best model for this computer at any time, not only on first run:

- **Models** offers **Best model for this computer**, which reopens the first-run recommendation: the choice is downloaded, loaded and opened in Chat.
- `magnitude models setup` does the same from a terminal and waits until the model is ready.
- Qwen4 35B-A3B gains the unsloth UD-IQ2_XXS quant, which is recommended where the larger quants are too slow, such as 8 GB GPUs with 16 GB of RAM.
