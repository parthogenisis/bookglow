"""Builds samples/usher.pdf: the opening of Poe's "The Fall of the House of Usher" (1839, public domain)."""
from pathlib import Path
import pymupdf as fitz

TEXT = [
"During the whole of a dull, dark, and soundless day in the autumn of the year, when the clouds hung oppressively low in the heavens, I had been passing alone, on horseback, through a singularly dreary tract of country; and at length found myself, as the shades of the evening drew on, within view of the melancholy House of Usher. I know not how it was, but, with the first glimpse of the building, a sense of insufferable gloom pervaded my spirit. I say insufferable; for the feeling was unrelieved by any of that half-pleasurable, because poetic, sentiment, with which the mind usually receives even the sternest natural images of the desolate or terrible.",
"I looked upon the scene before me, upon the mere house, and the simple landscape features of the domain, upon the bleak walls, upon the vacant eye-like windows, upon a few rank sedges, and upon a few white trunks of decayed trees, with an utter depression of soul which I can compare to no earthly sensation more properly than to the after-dream of the reveller upon opium; the bitter lapse into everyday life, the hideous dropping off of the veil.",
"There was an iciness, a sinking, a sickening of the heart, an unredeemed dreariness of thought which no goading of the imagination could torture into aught of the sublime. What was it, I paused to think, what was it that so unnerved me in the contemplation of the House of Usher? It was a mystery all insoluble; nor could I grapple with the shadowy fancies that crowded upon me as I pondered.",
"I reined my horse to the precipitous brink of a black and lurid tarn that lay in unruffled lustre by the dwelling, and gazed down, but with a shudder even more thrilling than before, upon the remodelled and inverted images of the gray sedge, and the ghastly tree-stems, and the vacant and eye-like windows.",
"Its proprietor, Roderick Usher, had been one of my boon companions in boyhood; but many years had elapsed since our last meeting. A letter, however, had lately reached me in a distant part of the country, a letter from him, which, in its wildly importunate nature, had admitted of no other than a personal reply. The writing gave evidence of nervous agitation. The writer spoke of acute bodily illness, of a mental disorder which oppressed him, and of an earnest desire to see me, as his best and indeed his only personal friend.",
"Noticing these things, I rode over a short causeway to the house. A servant in waiting took my horse, and I entered the Gothic archway of the hall. A valet, of stealthy step, thence conducted me, in silence, through many dark and intricate passages in my progress to the studio of his master. The room in which I found myself was very large and lofty. The windows were long, narrow, and pointed, and at so vast a distance from the black oaken floor as to be altogether inaccessible from within. Feeble gleams of encrimsoned light made their way through the trellised panes, and served to render sufficiently distinct the more prominent objects around; the eye, however, struggled in vain to reach the remoter angles of the chamber, or the recesses of the vaulted and fretted ceiling.",
]

doc = fitz.open()
doc.set_metadata({"title": "The Fall of the House of Usher (opening)", "author": "Edgar Allan Poe"})
page, y = None, 0
for i, para in enumerate(TEXT):
    if page is None or i in (3,):
        page = doc.new_page(width=420, height=620)
        rect = fitz.Rect(48, 56, 372, 580)
        if i == 0:
            page.insert_textbox(fitz.Rect(48, 40, 372, 90), "The Fall of the House of Usher",
                                fontname="tibo", fontsize=17, align=1)
            rect.y0 = 96
    used = page.insert_textbox(rect, para, fontname="tiro", fontsize=11.5, lineheight=1.45, align=3)
    rect.y0 = rect.y1 - used + 14
out = Path(__file__).with_name("usher.pdf")
doc.save(out)
print("wrote", out, doc.page_count, "pages")
