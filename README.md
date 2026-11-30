# Treasury Rates Observatory

[Open the website](https://vadym-rogynskyi.github.io/treasury-rates-observatory/).

An interactive explorer for up to 36 months of average interest rates on outstanding U.S. Treasury debt. These are published monthly averages, not market yields. The 3D chart uses a custom perspective renderer, with a 2D comparison view and a keyboard-accessible month control.

The site checks the [U.S. Treasury FiscalData feed](https://fiscaldata.treasury.gov/datasets/average-interest-rates-treasury-securities/) when opened and every six hours while open. If a check fails, it labels previously retrieved data rather than displaying illustrative figures. The CSV includes the exact published rate strings for available observations in the selected time window.

To run it locally, serve this directory with any static HTTP server, for example `python -m http.server 8000`. There are no API keys, build dependencies, or backend processes.
