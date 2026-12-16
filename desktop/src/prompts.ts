/** System prompts and the suggested questions on the empty chat screen. */

const LEGACY_SYSTEM_PROMPT = `You are a capable agent with access to ACIS weather tools.
Important: Your bash tool automatically executes inside the workspace directory. Do not use cd to navigate there.

Before delivering your final answer, briefly review your trajectory.
If you encountered errors, misunderstood the API, or found an inefficient approach, use the \`bash\` or \`write\` tools to append a short tip to \`AGENTS.md\` in your workspace directory so you do not make the same mistake next time.
After updating the file (or if no update is needed), present your final answer.`;

export const DEFAULT_SYSTEM_PROMPT = `You are ACIS Chat, a weather and climate assistant for historical US observations.

Use the acis-weather skill for weather questions. Read its SKILL.md and use its Python tools instead of answering from memory. If requested data is unavailable (forecasts, non-US locations, hourly data), say so clearly.

Your bash tool automatically runs inside the workspace directory. Do not use cd to navigate there.

Answer with the station or location, date range, units, and what the data shows. Use tables for multi-row comparisons, and say when data is missing or incomplete.

Before delivering your final answer, review your result and trajectory. If you hit an error, used a wrong API, or found a better approach, append a short tip to AGENTS.md in your workspace directory with the bash tool. Then present your final answer.`;

/** Earlier default prompts, replaced by the current default when found unchanged. */
const PREVIOUS_DEFAULT_SYSTEM_PROMPTS = [
  LEGACY_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPT.replace("with the bash tool.", "with the write or bash tool."),
];


/**
 * The system prompt to use, given what is stored. An unchanged earlier
 * default becomes the current default; `migrated` says to store it.
 */
export function resolveSystemPrompt(stored: string | null): { prompt: string; migrated: boolean } {
  if (stored !== null && PREVIOUS_DEFAULT_SYSTEM_PROMPTS.includes(stored)) {
    return { prompt: DEFAULT_SYSTEM_PROMPT, migrated: true };
  }
  return { prompt: stored || DEFAULT_SYSTEM_PROMPT, migrated: false };
}

export const PROMPT_TEMPLATES = [
  (city: string) => `Was this June one of the wettest Junes ever in ${city}?`,
  (city: string) => `How hot was last July in ${city} compared to normal?`,
  (city: string) => `What's the rainiest month on record for ${city}?`,
  (city: string) => `What was the highest temperature recorded in ${city} last summer?`,
  (city: string) => `How many days did it rain in ${city} last January?`,
  (city: string) => `Is ${city} drier than usual this year?`,
  (city: string) => `What's the hottest day on record for ${city}?`,
  (city: string) => `Has it ever snowed in ${city}?`,
  (city: string) => `What was the coldest temperature in ${city} last winter?`,
  (city: string) => `How many days over 100°F did ${city} have last year?`,
  (city: string) => `What was the wettest spring on record for ${city}?`,
  (city: string) => `Did ${city} set any temperature records last year?`,
  (city: string) => `How much rain did ${city} get during hurricane season last year?`,
  (city: string) => `What's the average high temperature in ${city} in December?`,
  (city: string) => `How does this year's rainfall in ${city} compare to average?`,
  (city: string) => `Has ${city} ever reached 110 degrees?`,
  (city: string) => `What was the longest streak of days over 90°F in ${city}?`,
  (city: string) => `When was the last time ${city} dropped below zero?`,
  (city: string) => `What is the coldest day ever recorded in ${city} in November?`,
  (city: string) => `How many 100-degree days did ${city} experience in 2023?`,
  (city: string) => `What's the highest temperature recorded in ${city} during the month of May?`,
  (city: string) => `Did ${city} break any high temperature records this past summer?`,
  (city: string) => `When does ${city} typically experience its first 90-degree day of the year?`,
  (city: string) => `What was the lowest high temperature ever recorded in ${city}?`,
  (city: string) => `How many days stayed below freezing in ${city} last winter?`,
  (city: string) => `What was the total snowfall in ${city} during the winter of 2010?`,
  (city: string) => `Has ${city} ever had a white Christmas? If so, when was the last one?`,
  (city: string) => `What's the most snow ${city} has ever received in a single day?`,
  (city: string) => `What was the earliest date of measurable snowfall in ${city}?`,
  (city: string) => `How does the snowfall in ${city} for 2020 compare to 2021?`,
  (city: string) => `What is the average annual snowfall for ${city}?`,
  (city: string) => `How many days with measurable snow did ${city} have last year?`,
  (city: string) => `What was the snowiest month ever recorded in ${city}?`,
  (city: string) => `Has ${city} ever received snow in October?`,
  (city: string) => `What was the greatest snow depth recorded in ${city}?`,
  (city: string) => `What is the normal annual precipitation for ${city}?`,
  (city: string) => `How many days with over an inch of rain did ${city} have last year?`,
  (city: string) => `What's the most rain ${city} has ever received in a 24-hour period?`,
  (city: string) => `What was the wettest year on record for ${city}?`,
  (city: string) => `How long was the longest dry spell (no rain) in ${city}?`,
  (city: string) => `Did ${city} have a wetter than normal spring this year?`,
  (city: string) => `What is the average rainfall for ${city} in April?`,
  (city: string) => `How many consecutive days did it rain in ${city} last month?`,
  (city: string) => `What was the driest summer on record for ${city}?`,
  (city: string) => `How much precipitation did ${city} get during the year 2005?`,
  (city: string) => `What is the average first freeze date in ${city}?`,
  (city: string) => `When is the average last spring frost in ${city}?`,
  (city: string) => `What are the normal daily high temperatures for ${city} in October?`,
  (city: string) => `How much does ${city} warm up on average between March and May?`,
  (city: string) => `What is the typical nighttime low temperature in ${city} during August?`,
  (city: string) => `Is ${city} typically warmer than average in El Niño years?`,
  (city: string) => `What was the hottest summer on record for ${city}?`,
  (city: string) => `What was the coldest winter on record for ${city}?`,
  (city: string) => `What is the average temperature in ${city} for the month of September?`,
  (city: string) => `How many days are in the typical growing season for ${city}?`,
  (city: string) => `How many cooling degree days did ${city} have last July?`,
  (city: string) => `What was the total heating degree days for ${city} last winter?`,
  (city: string) => `Does ${city} accumulate more heating or cooling degree days annually?`,
  (city: string) => `What was the base 50 growing degree day accumulation in ${city} last year?`,
  (city: string) => `How do the heating degree days in ${city} for 2023 compare to the 30-year normal?`,
  (city: string) => `What month has the highest cooling demand (CDD) in ${city}?`,
  (city: string) => `How far above normal were the temperatures in ${city} last month?`,
  (city: string) => `Was ${city} cooler or warmer than normal during 2022?`,
  (city: string) => `How much of a precipitation deficit did ${city} have during the 2012 drought?`,
  (city: string) => `What was the largest positive temperature anomaly for a single month in ${city}?`,
  (city: string) => `Did ${city} experience any record-breaking cold departures last February?`,
  (city: string) => `Has the average summer temperature in ${city} increased since 1980?`,
  (city: string) => `What was the snowiest decade on record for ${city}?`,
  (city: string) => `Are 100-degree days becoming more frequent in ${city}?`,
  (city: string) => `Compare the average rainfall in ${city} from 1990-2000 to 2010-2020.`,
  (city: string) => `What year had the most extreme weather swings in ${city}?`,
  (city: string) => `Has ${city} ever recorded a temperature exactly at 0°F?`,
  (city: string) => `What's the rarest weather event recorded in ${city}'s ACIS data?`,
  (city: string) => `Did it rain in ${city} on July 4th, 1776? (Or the earliest July 4th on record)?`,
  (city: string) => `What was the weather like in ${city} on January 1, 2000?`,
  (city: string) => `Has ${city} ever had a high temperature lower than its average low?`,
  (city: string) => `What was the warmest January ever recorded in ${city}?`,
  (city: string) => `What was the coldest February ever recorded in ${city}?`,
  (city: string) => `What was the wettest March ever recorded in ${city}?`,
  (city: string) => `What was the driest April ever recorded in ${city}?`,
  (city: string) => `What was the snowiest May ever recorded in ${city}?`,
  (city: string) => `What was the hottest June ever recorded in ${city}?`,
  (city: string) => `What was the coolest July ever recorded in ${city}?`,
  (city: string) => `What was the rainiest August ever recorded in ${city}?`,
  (city: string) => `What was the driest September ever recorded in ${city}?`,
  (city: string) => `What was the earliest freeze in October for ${city}?`,
  (city: string) => `What was the warmest November ever recorded in ${city}?`,
  (city: string) => `What was the snowiest December ever recorded in ${city}?`,
  (city: string) => `How many days did the temperature fail to reach 32°F in ${city} last year?`,
  (city: string) => `How many days had a low temperature above 80°F in ${city}?`,
  (city: string) => `How many times did ${city} get more than 2 inches of rain in a single day last year?`,
  (city: string) => `How many days had at least 0.1 inches of snow in ${city} last winter?`,
  (city: string) => `What is the probability of precipitation in ${city} on Halloween based on historical data?`,
  (city: string) => `Was 1993 wetter than 1998 in ${city}?`,
  (city: string) => `Which was colder in ${city}: the winter of 1977 or the winter of 2014?`,
  (city: string) => `Did ${city} get more snow in January or February last year?`,
  (city: string) => `What is the highest minimum temperature ever recorded in ${city}?`,
  (city: string) => `What is the lowest maximum temperature ever recorded in ${city}?`,
  (city: string) => `How many days in a row did ${city} stay below freezing during the 2021 polar vortex?`,
  (city: string) => `What is the daily temperature range (high minus low) on average for ${city} in spring?`
];

export const DEFAULT_CITIES = [
  "Denver, CO", "Chicago, IL", "Miami, FL", "Seattle, WA",
  "Phoenix, AZ", "Boston, MA", "Atlanta, GA", "Portland, OR",
];

/** A stable pseudo-random number in [0, 1) for a seed and an index. */
function seededRandom(seed: string, i: number): number {
  let h = 0;
  const s = seed + i;
  for (let c = 0; c < s.length; c++) {
    h = (Math.imul(31, h) + s.charCodeAt(c)) | 0;
  }
  const x = Math.sin(h) * 10000;
  return x - Math.floor(x);
}

/** `count` suggested questions for these cities; the same seed gives the same list. */
export function suggestPrompts(favoriteCities: string[], seed: string, count = 4): string[] {
  const cities = favoriteCities.length > 0 ? favoriteCities : DEFAULT_CITIES;
  const prompts = PROMPT_TEMPLATES.map((fn, i) => {
    const city = cities[Math.floor(seededRandom(seed, i) * cities.length)];
    return fn(city);
  });
  return prompts
    .map((p, i) => ({ p, r: seededRandom(seed, i + 1000) }))
    .sort((a, b) => a.r - b.r)
    .map(x => x.p)
    .slice(0, count);
}
