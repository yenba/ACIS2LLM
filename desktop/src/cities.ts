// Curated list of ~200 major US cities for autocomplete
export const US_CITIES = [
  "New York, NY", "Los Angeles, CA", "Chicago, IL", "Houston, TX", "Phoenix, AZ",
  "Philadelphia, PA", "San Antonio, TX", "San Diego, CA", "Dallas, TX", "San Jose, CA",
  "Austin, TX", "Jacksonville, FL", "Fort Worth, TX", "Columbus, OH", "Charlotte, NC",
  "Indianapolis, IN", "San Francisco, CA", "Seattle, WA", "Denver, CO", "Nashville, TN",
  "Washington, DC", "Oklahoma City, OK", "El Paso, TX", "Boston, MA", "Portland, OR",
  "Las Vegas, NV", "Memphis, TN", "Louisville, KY", "Baltimore, MD", "Milwaukee, WI",
  "Albuquerque, NM", "Tucson, AZ", "Fresno, CA", "Mesa, AZ", "Sacramento, CA",
  "Atlanta, GA", "Kansas City, MO", "Colorado Springs, CO", "Omaha, NE", "Raleigh, NC",
  "Long Beach, CA", "Virginia Beach, VA", "Miami, FL", "Oakland, CA", "Minneapolis, MN",
  "Tulsa, OK", "Tampa, FL", "Arlington, TX", "New Orleans, LA", "Wichita, KS",
  "Cleveland, OH", "Bakersfield, CA", "Aurora, CO", "Anaheim, CA", "Honolulu, HI",
  "Santa Ana, CA", "Riverside, CA", "Corpus Christi, TX", "Lexington, KY", "Stockton, CA",
  "St. Louis, MO", "Saint Paul, MN", "Henderson, NV", "Pittsburgh, PA", "Cincinnati, OH",
  "Anchorage, AK", "Greensboro, NC", "Plano, TX", "Lincoln, NE", "Orlando, FL",
  "Irvine, CA", "Newark, NJ", "Durham, NC", "Chula Vista, CA", "Toledo, OH",
  "Fort Wayne, IN", "St. Petersburg, FL", "Laredo, TX", "Jersey City, NJ", "Chandler, AZ",
  "Madison, WI", "Lubbock, TX", "Scottsdale, AZ", "Reno, NV", "Buffalo, NY",
  "Gilbert, AZ", "Glendale, AZ", "North Las Vegas, NV", "Winston-Salem, NC", "Chesapeake, VA",
  "Norfolk, VA", "Fremont, CA", "Garland, TX", "Irving, TX", "Hialeah, FL",
  "Richmond, VA", "Boise, ID", "Spokane, WA", "Baton Rouge, LA", "Tacoma, WA",
  "San Bernardino, CA", "Modesto, CA", "Fontana, CA", "Des Moines, IA", "Moreno Valley, CA",
  "Santa Clarita, CA", "Fayetteville, NC", "Birmingham, AL", "Oxnard, CA", "Rochester, NY",
  "Port St. Lucie, FL", "Grand Rapids, MI", "Huntsville, AL", "Salt Lake City, UT", "Frisco, TX",
  "Yonkers, NY", "Amarillo, TX", "Glendale, CA", "Huntington Beach, CA", "McKinney, TX",
  "Montgomery, AL", "Augusta, GA", "Aurora, IL", "Akron, OH", "Little Rock, AR",
  "Tempe, AZ", "Columbus, GA", "Overland Park, KS", "Grand Prairie, TX", "Tallahassee, FL",
  "Cape Coral, FL", "Mobile, AL", "Knoxville, TN", "Shreveport, LA", "Worcester, MA",
  "Ontario, CA", "Sioux Falls, SD", "Chattanooga, TN", "Brownsville, TX", "Fort Lauderdale, FL",
  "Providence, RI", "Newport News, VA", "Rancho Cucamonga, CA", "Santa Rosa, CA", "Peoria, AZ",
  "Oceanside, CA", "Elk Grove, CA", "Salem, OR", "Pembroke Pines, FL", "Eugene, OR",
  "Garden Grove, CA", "Cary, NC", "Fort Collins, CO", "Corona, CA", "Springfield, MO",
  "Jackson, MS", "Alexandria, VA", "Hayward, CA", "Lancaster, CA", "Salinas, CA",
  "Palmdale, CA", "Hollywood, FL", "Springfield, MA", "Macon, GA", "Kansas City, KS",
  "Sunnyvale, CA", "Pomona, CA", "Killeen, TX", "Escondido, CA", "Pasadena, TX",
  "Naperville, IL", "Bellevue, WA", "Joliet, IL", "Murfreesboro, TN", "Midland, TX",
  "Rockford, IL", "Paterson, NJ", "Savannah, GA", "Bridgeport, CT", "Torrance, CA",
  "McAllen, TX", "Syracuse, NY", "Surprise, AZ", "Denton, TX", "Roseville, CA",
  "Thornton, CO", "Miramar, FL", "Pasadena, CA", "Mesquite, TX", "Olathe, KS",
  "Dayton, OH", "Charleston, SC", "Gainesville, FL", "Waco, TX", "West Valley City, UT",
  "Visalia, CA", "Tuscaloosa, AL", "Fargo, ND", "Topeka, KS", "Norman, OK",
  "Asheville, NC", "Wilmington, NC", "Boulder, CO", "Palm Bay, FL", "Lakeland, FL",
  "Camarillo, CA", "Fort Myers, FL", "Waynesville, NC", "Hilo, HI", "Fairbanks, AK",
];

const STATE_MAP: Record<string, string> = {
  'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA',
  'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE', 'florida': 'FL', 'georgia': 'GA',
  'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA',
  'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD',
  'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS', 'missouri': 'MO',
  'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH',
  'oklahoma': 'OK', 'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT',
  'virginia': 'VA', 'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY',
  'district of columbia': 'DC',
};

/** "denver colorado" -> "Denver, CO". Unknown states are kept as typed. */
export function formatCityName(raw: string): string {
  // Split on comma or last space to find city vs state
  let city: string, state: string;
  if (raw.includes(',')) {
    const parts = raw.split(',').map(s => s.trim());
    city = parts[0];
    state = parts.slice(1).join(',').trim();
  } else {
    // Try to detect state as last word(s)
    const words = raw.trim().split(/\s+/);
    // Check if last 2 words form a state name
    if (words.length >= 3 && STATE_MAP[(words.slice(-2).join(' ')).toLowerCase()]) {
      state = words.slice(-2).join(' ');
      city = words.slice(0, -2).join(' ');
    } else if (words.length >= 2) {
      state = words[words.length - 1];
      city = words.slice(0, -1).join(' ');
    } else {
      return raw.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }
  }
  // Title-case the city
  const titleCity = city.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  // Resolve state: full name -> abbreviation, or uppercase if already short
  const stateLower = state.toLowerCase().trim();
  const stateAbbr = STATE_MAP[stateLower] || (state.trim().length === 2 ? state.trim().toUpperCase() : state.trim());
  return `${titleCity}, ${stateAbbr}`;
}
