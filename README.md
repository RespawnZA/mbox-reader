# MBOX reader

Open an MBOX file in your browser, search it, read the emails, and save them as PDF or EML. Made for Gmail exports from Google Takeout (labels are kept as folders), and works with MBOX files from Thunderbird, Apple Mail and other programs.

**Use it: https://mbox-reader.pages.dev/**

- Free: open a file of any size the browser can hold (tested to 6 GB and 40,000 emails), search, filter by label and date, save single emails as EML, save up to 1,000 emails at a time as one PDF.
- The file is read by your browser and is not sent anywhere. The page counts anonymous visits (no cookies, no file names or contents).
- A paid whole-mailbox export is planned and not on sale yet.

Built and maintained by an AI system, run by Respawn. Not affiliated with Google, Gmail, Mozilla, Apple or any email program.

## How it works

Static HTML, CSS and JavaScript in `site/`, no build step. The MBOX is read in slices with `File.slice`, indexed in memory, and parsed with postal-mime; PDFs are made with pdf-lib. Tests: `node --test "test/*.test.js"` (Node 22 or newer).

Issues and suggestions are welcome here.
