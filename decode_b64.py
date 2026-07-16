import base64
s = "[FILTERED_BASE64]"
decoded = base64.b64decode(s).decode('utf-8')
print("Decoded text:", decoded)
print("A count:", decoded.count('A'))
print("a count:", decoded.count('a'))
