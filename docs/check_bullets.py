import json
with open(r'C:\work\arni-code\docs\outline.json', 'r', encoding='utf-8-sig') as f:
    plan = json.load(f)
for i, slide in enumerate(plan['slides']):
    for j, bullet in enumerate(slide.get('bullets', [])):
        if len(bullet) > 150:
            print(f'Slide {i+1} bullet {j+1}: {len(bullet)} chars - {bullet[:80]}...')
    if len(slide.get('bullets', [])) > 6:
        print(f'Slide {i+1}: {len(slide["bullets"])} bullets (max 6)')