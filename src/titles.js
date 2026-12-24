// HBP exports often truncate a planning agency's name before appending the
// report type. Resolve recognized stems only, independently of the district.
const agencies = [
  [/^(?:associationof)?(?:montere|monetere|monterey|moneterey)(?:bay(?:area(?:governments)?)?)?$|^ambag$/, 'Monterey'],
  [/^sacramentoarea(?:counci.*)?$|^sacog$/, 'Sacramento'],
  [/^sanluisobispocouncil.*$|^slocog$/, 'San Luis Obispo'],
  [/^sanbernardinoassocia.*$/, 'San Bernardino'],
  [/^santabarbaracounty.*$|^sbcag$/, 'Santa Barbara'],
  [/^sanjoaquincounty.*$|^sjcog$/, 'San Joaquin'],
  [/^sandiegoassociation.*$|^sandag$/, 'San Diego'],
  [/^imperialvalley.*$/, 'Imperial Valley'],
  [/^counciloffresnocount.*$|^cofcg$/, 'Fresno'],
  [/^stanislausarea.*$|^stancog$/, 'Stanislaus'],
  [/^nonmpo(?:region)?$/, 'Non-MPO'],
  [/^metropolitantranspor.*$|^mtc$/, 'MTC']
]
const counties = ('Alameda|Alpine|Amador|Butte|Calaveras|Colusa|Contra Costa|Del Norte|El Dorado|Fresno|' +
  'Glenn|Humboldt|Imperial|Inyo|Kern|Kings|Lake|Lassen|Los Angeles|Madera|Marin|Mariposa|Mendocino|' +
  'Merced|Modoc|Mono|Monterey|Napa|Nevada|Orange|Placer|Plumas|Riverside|Sacramento|San Benito|' +
  'San Bernardino|San Diego|San Francisco|San Joaquin|San Luis Obispo|San Mateo|Santa Barbara|' +
  'Santa Clara|Santa Cruz|Shasta|Sierra|Siskiyou|Solano|Sonoma|Stanislaus|Sutter|Tehama|Trinity|' +
  'Tulare|Tuolumne|Ventura|Yolo|Yuba').split('|')

function place(prefix) {
  const label = prefix.replace(/^\s*(?:dist(?:rict)?|d)[ ._-]*\d+[ ._-]*/i, '')
    .replace(/[_-]+/g, ' ').replace(/\s+/g,' ').trim()
  const key = label.toLowerCase().replace(/[^a-z]/g,'')
  const agency = agencies.find(([pattern]) => pattern.test(key))
  if (agency) return agency[1]
  const county = counties.find(name => {
    const stem = name.toLowerCase().replaceAll(' ', '')
    return key === stem || key.startsWith(stem + 'county')
  })
  if (county) return county
  // Accept a plainly written place before the report type, never arbitrary
  // paths, project numbers, workflow suffixes or unknown agency fragments.
  if (!/^[\p{L}.'’ ]{2,40}$/u.test(label) || /county|council|assoc|transpor|region|backup|draft|final|copy|report|test|hbp|private/i.test(label) ||
      label.split(' ').some(word => word.length > 13)) return ''
  return label.split(' ').map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ')
}

export function validDate(value) {
  if (!/^\d{8}$/.test(value)) return false
  const date = new Date(Date.UTC(+value.slice(0,4), +value.slice(4,6)-1, +value.slice(6)))
  return date.toISOString().slice(0,10).replaceAll('-','') === value
}

export function titleParts(filename, detectedType) {
  const base = filename.split(/[\\/]/).at(-1).replace(/\.pdf$/i,'')
  const type = /lump[ _-]*sum[ _-]*(?:back[ _-]*up|item)|line[ _-]*item/i.exec(base)
  const dates = [...base.matchAll(/(?:^|\D)((?:19|20)\d\d[-_. ]?\d\d[-_. ]?\d\d)(?!\d)/g)]
  const date = dates.length === 1 ? dates[0][1].replace(/\D/g, '') : ''
  const city = type ? place(base.slice(0,type.index)) : ''
  return { city, type: detectedType, date: validDate(date) ? date : '' }
}

export function formatTitle({city,type,date}) {
  return city.trim() && type.trim() && validDate(date) ? [city.trim(),type.trim(),date].join(' ') : ''
}
