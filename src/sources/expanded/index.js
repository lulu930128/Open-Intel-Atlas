import { societySources } from "./society.js";
import { industrySources } from "./industry.js";
import { productSources } from "./products.js";
import { googleSources } from "./google.js";

export const expandedSources = [...productSources, ...googleSources, ...societySources, ...industrySources];
