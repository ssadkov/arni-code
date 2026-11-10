import json
with open(r'C:\Users\Sergei\AppData\Local\Temp\1793866735996-copilot-tool-output-19b632b80c4e4a8b9f2c0125763aad6e.txt', 'r', encoding='utf-8') as f:
    content = f.read()
data = json.loads(content)
print(f'Total slides: {len(data["slides"])}')
for slide in data['slides']:
    print(f'Slide {slide["number"]}: {slide["text"][0]}')