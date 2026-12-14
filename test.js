// Self-check for currency hints and the streamed answer parser: node test.js
const assert = require('assert');
const { hintText, itemScanner, looksLikeMoney, pageLang, textLang } = require('./extension/content.js');

const rates = { USD: 1, EUR: 0.9, CAD: 1.4, SEK: 10 };
const both = ['EUR', 'USD'];

assert.strictEqual(hintText([{ text: '14 $', amount: 14, currency: 'CAD' }], rates, both), '≈ €9.00 / $10.00');
// EUR amount is not converted to EUR, only to USD
assert.strictEqual(hintText([{ text: '€9', amount: 9, currency: 'EUR' }], rates, both), '≈ $10.00');
// Nothing to add when the only target is the same currency
assert.strictEqual(hintText([{ text: '$5', amount: 5, currency: 'USD' }], rates, ['USD']), '');
// Several amounts in one node, large values have no decimals
assert.strictEqual(hintText([
  { text: '1 500 kr', amount: 1500, currency: 'SEK' },
  { text: '20 kr', amount: 20, currency: 'SEK' },
], rates, ['EUR']), '≈ €135; ≈ €1.80');
// Unknown currency or no amounts: no hint
assert.strictEqual(hintText([{ text: '10 XYZ', amount: 10, currency: 'XYZ' }], rates, both), '');
assert.strictEqual(hintText([], rates, both), '');

// Currency-only pre-check: digits plus a currency symbol/code in the surrounding text
assert(looksLikeMoney('199 900', '199 900 Ft'));
assert(looksLikeMoney('€12.50', '€12.50'));
assert(looksLikeMoney('1 299', 'Total: 1 299 kr'));
assert(looksLikeMoney('49,99', '49,99 zł'));
assert(!looksLikeMoney('2026', 'December 12, 2026'));
assert(!looksLikeMoney('180 x 40 cm', '180 x 40 cm'));
assert(!looksLikeMoney('5', 'Frank5 replied')); // "Fr"/"kr" inside words do not count
assert(!looksLikeMoney('Ft', 'Ft')); // no digits

// Declared page language is checked against the text
assert.strictEqual(pageLang('en-US', 'Free delivery and returns on all sofas in Budapest'), 'en');
assert.strictEqual(pageLang('en', 'Kiadó lakás a XIII. kerületben, Szabolcs utca, erkéllyel és lifttel'), '');
assert.strictEqual(pageLang('ru', 'Доставка по всей стране'), 'ru');
assert.strictEqual(pageLang('ru', 'Ingyenes szállítás'), '');
assert.strictEqual(pageLang('hu', 'Ingyenes szállítás'), 'hu');
assert.strictEqual(pageLang('', 'anything'), '');
const en = 'Free delivery and returns on all sofas, order today and pay later. ';
assert.strictEqual(pageLang('', en), 'en');
assert.strictEqual(pageLang('hu', en), 'hu');
assert.strictEqual(pageLang('ru', en), 'en');
assert.strictEqual(pageLang('', 'Доставка по всей стране, оплата при получении, возврат в течение месяца'), 'ru');
assert.strictEqual(pageLang('', 'Kiadó lakás a XIII. kerületben, Szabolcs utca, erkéllyel és lifttel, azonnal'), '');

// Streamed answer split into tiny pieces: items arrive one by one, braces and quotes inside strings are ignored
const answer = JSON.stringify({ items: [
  { id: 0, amounts: [{ text: '199 900', amount: 199900, currency: 'HUF' }], text: 'Цена {x} "в" [скобках] \\ 199 900' },
  { id: 1, amounts: [], text: '}]' },
] });
const got = [];
const feed = itemScanner(i => got.push(i));
for (let i = 0; i < answer.length; i += 3) {
  feed(answer.slice(i, i + 3));
  if (i < answer.indexOf('"id":1')) assert(got.length <= 1);
}
assert.deepStrictEqual(got, JSON.parse(answer).items);


assert.strictEqual(textLang('How is this legal? Spyro is $59.99 here'), 'en');
assert.strictEqual(textLang('Как это законно? Spyro стоит $59.99'), 'ru');
assert.strictEqual(textLang('Hogy lehet ez legális? Kiadó lakás'), '');
assert.strictEqual(textLang('Como isso é legal? Não entendo nada'), '');
assert.strictEqual(textLang('これはどうして合法なのですか、本当にわかりません'), '');
assert.strictEqual(textLang('Share'), '');

console.log('ok');
