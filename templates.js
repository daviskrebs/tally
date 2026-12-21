// Preset events. Starting one creates an event from it; everything an event needs to run
// (layout, wording, categories, criteria, entries) lives here or in the event record.
//
// Event shape (shared with events created on the landing page):
//   name, place, layout: 'streets' (house numbers by block and side) | 'list' (named entries)
//   nouns: words the app uses for entries and sections, e.g. house/street or entry/section
//   theme: optional look, e.g. 'lights'
//   categories: [{ key, label, sub }]
//   criteria:   [{ key, label, desc, cats }]   cats: category keys it applies to, or null for all
//   minJudges:  judges needed before an entry places
//   sections:   [{ name, entries: [string], boundary, side, sideLabel }]
//   allowAdd:   judges may add an entry that isn't listed (e.g. a house the data missed)
(function () {
  const B = window.TALLY_BELLEVUE, A = (window.TALLY_BELLEVUE_ADDRESSES || {}).streets || {};
  const bellevue = {
    key: 'bellevue',
    name: 'Bellevue Holiday Lights Competition',
    place: 'Richmond, VA',
    blurb: 'Holiday lights in the Bellevue neighborhood, judged street by street.',
    layout: 'streets',
    theme: 'lights',
    nouns: { entry: 'house', entries: 'houses', section: 'street', sections: 'streets', skip: 'No display' },
    categories: [
      { key: 'wonderful', label: "It's a Wonderful Life", sub: 'Traditional, no inflatables' },
      { key: 'anything', label: 'Anything Goes', sub: 'Unique!' },
      { key: 'tree', label: 'Oh, Christmas Tree', sub: 'Best single tree' },
      { key: 'doors', label: 'Best Doors in Bellevue', sub: '' },
    ],
    criteria: [
      { key: 'curb', label: 'Curb Appeal', desc: 'First impression: wow factor from the street', cats: null },
      { key: 'overall', label: 'Overall Presentation', desc: 'Cohesion, effort, and execution', cats: null },
      { key: 'unique', label: 'Unique Design', desc: 'Creative use of lights and decorations', cats: ['anything'] },
    ],
    minJudges: 3,
    allowAdd: true,
    // Houses the organizers spotted ahead of time, with a suggested category. The host sees them
    // marked on the street and the category preselected, but can pick any category.
    suggested: {
      '1218 Amherst Avenue': 'wonderful',
      '1507 Bellevue Avenue': 'doors',
      '1602 Bellevue Avenue': 'doors',
      '1620 Claremont Avenue': 'doors',
      '1413 Claremont Avenue': 'tree',
      '1402 Claremont Avenue': 'anything',
      '1405 Claremont Avenue': 'wonderful',
      '1411 Claremont Avenue': 'doors',
      '3806 Fauquier Avenue': 'tree',
      '3857 Fauquier Avenue': 'anything',
      '3954 Fauquier Avenue': 'doors',
      '3964 Fauquier Avenue': 'anything',
      '3965 Fauquier Avenue': 'anything',
      '1509 Greycourt Avenue': 'anything',
      '3833 Hermitage Road': 'wonderful',
      '1414 Lorraine Avenue': 'doors',
      '1416 Lorraine Avenue': 'tree',
      '1404 Lorraine Avenue': 'wonderful',
      '4409 Newport Drive': 'wonderful',
      '4306 Newport Drive': 'anything',
      '4408 Newport Drive': 'doors',
      '4511 Newport Drive': 'wonderful',
      '1307 Nottoway Avenue': 'wonderful',
      '1613 Pope Avenue': 'doors',
      '1619 Princeton Road': 'anything',
      '1205 Stanhope Avenue': 'wonderful',
      '1201 Westbrook Avenue': 'wonderful',
      '1435 Westbrook Avenue': 'wonderful',
      '1613 Westbrook Avenue': 'wonderful',
      '1225 Westminster Avenue': 'wonderful',
      '1236 Westminster Avenue': 'tree',
      '1240 Westminster Avenue': 'wonderful',
    },
    source: (window.TALLY_BELLEVUE_ADDRESSES || {}).source || null,
    sourceDate: (window.TALLY_BELLEVUE_ADDRESSES || {}).generatedAt || null,
    sections: B ? B.STREETS.map(s => ({ name: s.name, entries: A[s.name] || [], boundary: !!s.boundary, side: s.side || null, sideLabel: s.sideLabel || null })) : [],
  };
  bellevue.count = bellevue.sections.reduce((n, s) => n + s.entries.length, 0);
  window.TALLY_TEMPLATES = { bellevue };
})();
