import { useEffect, useState } from "react";
// Shared with the Worker, which renders a brief's grade and figures into the
// HTML before any script runs; neither may pull React in.
import { getGrade } from "../../lib/grades.js";
import { finFigures } from "../../lib/pages.js";

// ─── Company registry, grades, quarters — shared reference data ───────────────
const COMPANIES = {
  // Mega-cap Tech
  AAPL:  {name:"Apple Inc.",                        sector:"Consumer Electronics",         color:"#1C1C1E"},
  MSFT:  {name:"Microsoft Corporation",             sector:"Cloud & Enterprise Software",  color:"#00A4EF"},
  AMZN:  {name:"Amazon.com, Inc.",                  sector:"E-commerce & Cloud",           color:"#FF9900"},
  NVDA:  {name:"NVIDIA Corporation",                sector:"Semiconductors",               color:"#76B900"},
  GOOG:  {name:"Alphabet Inc.",                     sector:"Digital Advertising",          color:"#4285F4"},
  GOOGL: {name:"Alphabet Inc.",                     sector:"Digital Advertising",          color:"#4285F4"},
  META:  {name:"Meta Platforms, Inc.",              sector:"Social Media",                 color:"#0668E1"},
  TSLA:  {name:"Tesla, Inc.",                       sector:"Electric Vehicles",            color:"#CC0000"},
  // Semiconductors
  MU:    {name:"Micron Technology, Inc.",           sector:"Memory Semiconductors",        color:"#003057"},
  SNDK:  {name:"SanDisk Corporation",               sector:"Semiconductor Storage",        color:"#E2001A"},
  AMD:   {name:"Advanced Micro Devices, Inc.",      sector:"Semiconductors",               color:"#ED1C24"},
  INTC:  {name:"Intel Corporation",                 sector:"Semiconductors",               color:"#0071C5"},
  QCOM:  {name:"QUALCOMM Incorporated",             sector:"Wireless Semiconductors",      color:"#3253DC"},
  TSM:   {name:"Taiwan Semiconductor Mfg. Co.",    sector:"Semiconductor Foundry",        color:"#1C6F9E"},
  AVGO:  {name:"Broadcom Inc.",                     sector:"Semiconductors",               color:"#CC4400"},
  AMAT:  {name:"Applied Materials, Inc.",           sector:"Semiconductor Equipment",      color:"#004A97"},
  LRCX:  {name:"Lam Research Corporation",         sector:"Semiconductor Equipment",      color:"#0052CC"},
  KLAC:  {name:"KLA Corporation",                   sector:"Semiconductor Equipment",      color:"#005F9E"},
  ASML:  {name:"ASML Holding N.V.",                 sector:"Semiconductor Equipment",      color:"#0083CA"},
  ARM:   {name:"Arm Holdings plc",                  sector:"Semiconductor IP",             color:"#007DC3"},
  SMCI:  {name:"Super Micro Computer, Inc.",        sector:"Server Systems",               color:"#1A4B7F"},
  MRVL:  {name:"Marvell Technology, Inc.",          sector:"Semiconductors",               color:"#006B3C"},
  MCHP:  {name:"Microchip Technology Inc.",         sector:"Semiconductors",               color:"#D30000"},
  ON:    {name:"ON Semiconductor Corporation",      sector:"Power Semiconductors",         color:"#0046D5"},
  NXPI:  {name:"NXP Semiconductors N.V.",           sector:"Automotive Semiconductors",    color:"#FF6200"},
  // Financial
  JPM:   {name:"JPMorgan Chase & Co.",              sector:"Investment Banking",           color:"#1A4080"},
  BAC:   {name:"Bank of America Corporation",       sector:"Consumer Banking",             color:"#E31837"},
  GS:    {name:"The Goldman Sachs Group, Inc.",     sector:"Investment Banking",           color:"#6D6E71"},
  MS:    {name:"Morgan Stanley",                    sector:"Investment Banking",           color:"#2A2B6A"},
  WFC:   {name:"Wells Fargo & Company",             sector:"Consumer Banking",             color:"#CC0000"},
  C:     {name:"Citigroup Inc.",                    sector:"Global Banking",               color:"#003B70"},
  V:     {name:"Visa Inc.",                         sector:"Payment Technology",           color:"#1A1F71"},
  MA:    {name:"Mastercard Incorporated",           sector:"Payment Technology",           color:"#EB001B"},
  AXP:   {name:"American Express Company",          sector:"Payment Technology",           color:"#007BC1"},
  BLK:   {name:"BlackRock, Inc.",                   sector:"Asset Management",             color:"#000000"},
  SCHW:  {name:"The Charles Schwab Corporation",   sector:"Brokerage & Wealth Management",color:"#00A0DF"},
  PYPL:  {name:"PayPal Holdings, Inc.",             sector:"Digital Payments",             color:"#003087"},
  SQ:    {name:"Block, Inc.",                       sector:"Financial Technology",         color:"#3E4348"},
  COIN:  {name:"Coinbase Global, Inc.",             sector:"Cryptocurrency Exchange",      color:"#0052FF"},
  SOFI:  {name:"SoFi Technologies, Inc.",           sector:"Digital Financial Services",   color:"#7F4DC7"},
  AFRM:  {name:"Affirm Holdings, Inc.",             sector:"Buy Now Pay Later",            color:"#0FA0EA"},
  // Healthcare / Pharma
  UNH:   {name:"UnitedHealth Group Incorporated",  sector:"Managed Healthcare",           color:"#007ABB"},
  JNJ:   {name:"Johnson & Johnson",                 sector:"Pharmaceuticals",              color:"#CC0000"},
  LLY:   {name:"Eli Lilly and Company",             sector:"Pharmaceuticals",              color:"#D52B1E"},
  MRK:   {name:"Merck & Co., Inc.",                 sector:"Pharmaceuticals",              color:"#00857C"},
  ABBV:  {name:"AbbVie Inc.",                       sector:"Biopharmaceuticals",           color:"#071D49"},
  PFE:   {name:"Pfizer Inc.",                       sector:"Pharmaceuticals",              color:"#0093D0"},
  BMY:   {name:"Bristol-Myers Squibb Company",      sector:"Pharmaceuticals",              color:"#003865"},
  AMGN:  {name:"Amgen Inc.",                        sector:"Biopharmaceuticals",           color:"#003865"},
  GILD:  {name:"Gilead Sciences, Inc.",             sector:"Biopharmaceuticals",           color:"#CC1F2D"},
  TMO:   {name:"Thermo Fisher Scientific Inc.",     sector:"Life Sciences Tools",          color:"#005FAE"},
  DHR:   {name:"Danaher Corporation",               sector:"Life Sciences Tools",          color:"#004B87"},
  MDT:   {name:"Medtronic plc",                     sector:"Medical Devices",              color:"#003087"},
  ABT:   {name:"Abbott Laboratories",               sector:"Medical Devices",              color:"#0066CC"},
  ISRG:  {name:"Intuitive Surgical, Inc.",          sector:"Medical Robotics",             color:"#00A5B4"},
  // Consumer / Retail
  WMT:   {name:"Walmart Inc.",                      sector:"Mass Market Retail",           color:"#0071CE"},
  COST:  {name:"Costco Wholesale Corporation",      sector:"Warehouse Retail",             color:"#005DAA"},
  TGT:   {name:"Target Corporation",               sector:"General Merchandise",          color:"#CC0000"},
  HD:    {name:"The Home Depot, Inc.",              sector:"Home Improvement Retail",      color:"#F96302"},
  LOW:   {name:"Lowe's Companies, Inc.",            sector:"Home Improvement Retail",      color:"#004990"},
  MCD:   {name:"McDonald's Corporation",            sector:"Quick Service Restaurants",    color:"#DA291C"},
  SBUX:  {name:"Starbucks Corporation",             sector:"Specialty Coffee",             color:"#00704A"},
  NKE:   {name:"NIKE, Inc.",                        sector:"Athletic Apparel & Footwear",  color:"#111111"},
  TJX:   {name:"The TJX Companies, Inc.",           sector:"Off-Price Retail",             color:"#CC0000"},
  PG:    {name:"The Procter & Gamble Company",      sector:"Consumer Staples",             color:"#003087"},
  KO:    {name:"The Coca-Cola Company",             sector:"Beverages",                    color:"#F40009"},
  PEP:   {name:"PepsiCo, Inc.",                     sector:"Beverages & Snacks",           color:"#004B87"},
  // Energy
  XOM:   {name:"Exxon Mobil Corporation",           sector:"Integrated Oil & Gas",         color:"#CC0000"},
  CVX:   {name:"Chevron Corporation",               sector:"Integrated Oil & Gas",         color:"#009DD9"},
  COP:   {name:"ConocoPhillips",                    sector:"Exploration & Production",     color:"#D40000"},
  SLB:   {name:"SLB (Schlumberger N.V.)",           sector:"Oilfield Services",            color:"#009DE0"},
  // Enterprise Technology
  CRM:   {name:"Salesforce, Inc.",                  sector:"Enterprise CRM Software",      color:"#00A1E0"},
  ADBE:  {name:"Adobe Inc.",                        sector:"Creative & Document Software", color:"#FF0000"},
  ORCL:  {name:"Oracle Corporation",               sector:"Enterprise Database & Cloud",  color:"#F80000"},
  NOW:   {name:"ServiceNow, Inc.",                  sector:"Enterprise Workflow Software", color:"#81B5A1"},
  SNOW:  {name:"Snowflake Inc.",                    sector:"Cloud Data Warehouse",         color:"#29B5E8"},
  PLTR:  {name:"Palantir Technologies Inc.",        sector:"AI & Government Analytics",    color:"#3D3D3D"},
  IBM:   {name:"IBM Corporation",                   sector:"Enterprise Technology",        color:"#006699"},
  CSCO:  {name:"Cisco Systems, Inc.",               sector:"Networking & Security",        color:"#049FD9"},
  DELL:  {name:"Dell Technologies Inc.",            sector:"Technology Infrastructure",    color:"#007DB8"},
  ACN:   {name:"Accenture plc",                     sector:"Technology Consulting",        color:"#A100FF"},
  // Cybersecurity
  CRWD:  {name:"CrowdStrike Holdings, Inc.",        sector:"Endpoint Cybersecurity",       color:"#CC0000"},
  PANW:  {name:"Palo Alto Networks, Inc.",          sector:"Network Cybersecurity",        color:"#FA582D"},
  ZS:    {name:"Zscaler, Inc.",                     sector:"Cloud Security",               color:"#00A1E0"},
  OKTA:  {name:"Okta, Inc.",                        sector:"Identity & Access Management", color:"#007DC1"},
  DDOG:  {name:"Datadog, Inc.",                     sector:"Cloud Observability",          color:"#632CA6"},
  NET:   {name:"Cloudflare, Inc.",                  sector:"Network Security & CDN",       color:"#F38020"},
  // Streaming / Entertainment / Media
  NFLX:  {name:"Netflix, Inc.",                     sector:"Streaming Entertainment",      color:"#E50914"},
  DIS:   {name:"The Walt Disney Company",           sector:"Entertainment & Media",        color:"#113CCF"},
  PARA:  {name:"Paramount Global",                  sector:"Media & Entertainment",        color:"#0057B8"},
  WBD:   {name:"Warner Bros. Discovery, Inc.",      sector:"Media & Entertainment",        color:"#003087"},
  // Aerospace / Defense
  BA:    {name:"The Boeing Company",                sector:"Aerospace & Defense",          color:"#003087"},
  LMT:   {name:"Lockheed Martin Corporation",      sector:"Defense & Aerospace",          color:"#1C4E8A"},
  RTX:   {name:"RTX Corporation",                   sector:"Defense & Aerospace",          color:"#003B70"},
  NOC:   {name:"Northrop Grumman Corporation",     sector:"Defense Electronics",          color:"#003B70"},
  GD:    {name:"General Dynamics Corporation",     sector:"Defense & Aerospace",          color:"#003087"},
  // Industrial
  CAT:   {name:"Caterpillar Inc.",                  sector:"Construction Equipment",       color:"#FFCD11"},
  DE:    {name:"Deere & Company",                   sector:"Agricultural Equipment",       color:"#367C2B"},
  HON:   {name:"Honeywell International Inc.",      sector:"Industrial Automation",        color:"#DA291C"},
  GE:    {name:"GE Aerospace",                      sector:"Aerospace Engines",            color:"#0033A0"},
  CAR:   {name:"Avis Budget Group, Inc.",           sector:"Vehicle Rental",               color:"#CC0000"},
  // Rideshare / Travel
  UBER:  {name:"Uber Technologies, Inc.",           sector:"Rideshare & Mobility",         color:"#000000"},
  LYFT:  {name:"Lyft, Inc.",                        sector:"Rideshare",                    color:"#FF00BF"},
  ABNB:  {name:"Airbnb, Inc.",                      sector:"Online Travel & Hospitality",  color:"#FF5A5F"},
  SHOP:  {name:"Shopify Inc.",                      sector:"E-commerce Infrastructure",    color:"#96BF48"},
  // Automotive
  F:     {name:"Ford Motor Company",               sector:"Automotive",                   color:"#003499"},
  GM:    {name:"General Motors Company",            sector:"Automotive",                   color:"#0A73BA"},
  RIVN:  {name:"Rivian Automotive, Inc.",           sector:"Electric Vehicles",            color:"#56B8E6"},
  LCID:  {name:"Lucid Group, Inc.",                 sector:"Electric Vehicles",            color:"#BF8700"},
  // Telecom
  T:     {name:"AT&T Inc.",                         sector:"Telecommunications",           color:"#00A8E0"},
  VZ:    {name:"Verizon Communications Inc.",       sector:"Telecommunications",           color:"#CD040B"},
  TMUS:  {name:"T-Mobile US, Inc.",                 sector:"Wireless Telecommunications",  color:"#E20074"},
  // Storage / Data
  WDC:   {name:"Western Digital Corporation",       sector:"Data Storage",                 color:"#0083CA"},
  STX:   {name:"Seagate Technology Holdings plc",  sector:"Data Storage",                 color:"#007DC5"},
  // REITs
  AMT:   {name:"American Tower Corporation",        sector:"Cell Tower REITs",             color:"#0057B8"},
  EQIX:  {name:"Equinix, Inc.",                     sector:"Data Center REITs",            color:"#DA291C"},
  PLD:   {name:"Prologis, Inc.",                    sector:"Industrial REITs",             color:"#00843D"},
  // Clean Energy
  ENPH:  {name:"Enphase Energy, Inc.",              sector:"Solar Energy Systems",         color:"#00485D"},
  SEDG:  {name:"SolarEdge Technologies, Inc.",      sector:"Solar Energy Systems",         color:"#6CC04A"},
  NEE:   {name:"NextEra Energy, Inc.",              sector:"Renewable Energy Utilities",   color:"#0076CE"},
};

const QUARTERS = ["Q1","Q2","Q3","Q4"];
const F200 = Object.keys(COMPANIES);

// Letter grade + quarter label from a 0–100 score. Colors harmonized with
// the Ink & Paper palette — green holds until C, ochre through C, red for D/F.
// Grades carry a CSS variable, not a hex, so they stay legible in both themes —
// the old fixed hexes were tuned for the cream palette and went muddy on dark.
// getGrade lives in lib/grades.js (shared with the Worker); its rules are there.

// The renderer expects top-level score/sentiment/sector/color. The mock builder
// supplies them, but the real API response nests score in scorecard.total and
// sentiment in newsSentiment.overall, and carries no sector/color at all. Fill
// any missing top-level fields so real + imported reports render correctly.
function normalizeReport(report) {
  const t = (report.ticker || "").toUpperCase();
  const co = COMPANIES[t] || {};
  return {
    ...report,
    ticker:    t || report.ticker,
    score:     report.score     ?? report.scorecard?.total     ?? 0,
    sentiment: report.sentiment ?? report.newsSentiment?.overall ?? "Mixed",
    sector:    report.sector    ?? co.sector ?? "Public Company",
    color:     report.color     ?? co.color  ?? "#666666",
    // ReportView iterates these unconditionally — a minimal import (ticker/
    // quarter/year/summary only) must not crash the renderer or poison history.
    financials:        Object.fromEntries(Object.entries(report.financials ?? {}).filter(([, v]) => v && v.label)),
    segmentHighlights: report.segmentHighlights ?? [],
    keyRisks:          report.keyRisks          ?? [],
    managementSignals: report.managementSignals ?? [],
    deepDiveRecs:      report.deepDiveRecs      ?? [],
    newsSentiment:     { overall: "Mixed", headlines: [], ...(report.newsSentiment || {}) },
    scorecard:         { total: report.score ?? report.scorecard?.total ?? 0, breakdown: [], ...(report.scorecard || {}) },
    forwardOutlook:    report.forwardOutlook
      ? { catalysts: [], callQuestions: [], ...report.forwardOutlook }
      : report.forwardOutlook,
    // The Setup (Pro): scenarios for next quarter. Absent on older reports and
    // on free-tier generations, so the renderer treats it as optional.
    theSetup: report.theSetup
      ? { scenarios: [], ...report.theSetup }
      : null,
    hindsight: Array.isArray(report.hindsight) ? report.hindsight : [],
    // Measured EDGAR slices. Absent on mock reports, on imported JSON and on
    // every brief generated before they existed, so the renderer treats each as
    // optional and the section drops out entirely when null.
    peers: report.peers?.metrics?.length ? report.peers : null,
    insiders: report.insiders?.openMarket || report.insiders?.majorHolderFilings ? report.insiders : null,
    filingLanguage: report.filingLanguage?.themes?.length ? report.filingLanguage : null,
  };
}

// The SEC snapshot of ~10k ticker names was over half the app's gzipped JS, and
// only fills names the registry, the calendar API and saved briefs don't have.
// So it loads as its own chunk, only when a view asks for it, and the view
// re-renders when it lands. Until then (or if it never does) names fall back.
let _names = null;
let _namesFlight = null;
function useCompanyNames(wanted = true) {
  const [names, setNames] = useState(_names);
  useEffect(() => {
    if (!wanted || _names) return;
    let alive = true;
    // ?raw keeps it one JSON string. A plain JSON import becomes a named
    // export per ticker plus the default object, which gzips 70% larger.
    _namesFlight ||= import("../data/company-names.json?raw").then(
      (m) => (_names = JSON.parse(m.default)),
      () => { _namesFlight = null; return null; }, // a failed chunk can be retried
    );
    _namesFlight.then((n) => { if (alive && n) setNames(n); });
    return () => { alive = false; };
  }, [wanted]);
  return names || _names;
}

// The calendar API stamps names from the same SEC file the snapshot was cut
// from, so a ticker it couldn't name isn't in the snapshot either. Calendar
// views want the snapshot only when the API sent no names at all — its SEC
// lookup failed.
const apiUnnamed = (days) => {
  const all = (days || []).flatMap((d) => d.entries || []);
  return all.length > 0 && !all.some((e) => e.name);
};

export { COMPANIES, QUARTERS, F200, getGrade, normalizeReport, finFigures, useCompanyNames, apiUnnamed };
