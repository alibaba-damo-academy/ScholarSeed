# Paper discovery

Use `scholarseed-cli discovery list` to browse the PaperHub feed. To filter,
send a `cat` value from the returned `category_list`. Use
`scholarseed-cli discovery detail` with a returned `id` to read that paper
and its related papers. Report an upstream error if the feed is unavailable.

Treat PaperHub metadata as source material. Cite the returned paper links.
For an explicit library import request, use the existing
`literature import-identifier` operation with a supported DOI or identifier.
