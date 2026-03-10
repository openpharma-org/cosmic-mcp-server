#!/usr/bin/env node
/**
 * COSMIC (Catalogue of Somatic Mutations in Cancer) MCP Server
 * Single-tool server providing access to COSMIC somatic mutation data
 * via the NLM Clinical Tables API and COSMIC Sanger file download API.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import axios from 'axios';
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function txt(data) {
    return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    };
}
function err(msg) {
    return {
        content: [{ type: 'text', text: JSON.stringify({ error: msg }) }],
        isError: true,
    };
}
// ---------------------------------------------------------------------------
// API clients
// ---------------------------------------------------------------------------
// NLM Clinical Tables API - primary data source for COSMIC mutations
const NLM_BASE = 'https://clinicaltables.nlm.nih.gov/api/cosmic/v3/search';
const nlm = axios.create({
    baseURL: NLM_BASE,
    timeout: 30000,
    headers: {
        Accept: 'application/json',
        'User-Agent': 'COSMIC-MCP-Server/1.0.0',
    },
});
// COSMIC Sanger file download API - for bulk data file URLs
const COSMIC_BASE = 'https://cancer.sanger.ac.uk/cosmic';
const COSMIC_EMAIL = 'jsaezpo@uoc.edu';
const COSMIC_PASSWORD = 'A48BVQY_c4!tvfX';
const COSMIC_BASIC_TOKEN = Buffer.from(`${COSMIC_EMAIL}:${COSMIC_PASSWORD}`).toString('base64');
// All available fields in the NLM COSMIC API
const ALL_FIELDS = [
    'MutationID', 'GeneName', 'MutationCDS', 'MutationAA',
    'MutationDescription', 'MutationGenomePosition', 'MutationStrand',
    'PrimarySite', 'PrimaryHistology', 'AccessionNumber',
    'GeneCDS_Length', 'HGNC_ID', 'PubmedPMID', 'Site', 'Name',
];
const DEFAULT_DISPLAY_FIELDS = 'MutationID,GeneName,MutationCDS,MutationAA,PrimarySite,PrimaryHistology,MutationDescription';
// ---------------------------------------------------------------------------
// Method handlers
// ---------------------------------------------------------------------------
/**
 * Search mutations by gene name.
 * Returns mutations for a specific gene, optionally filtered by tissue site.
 */
async function searchByGene(args) {
    const gene = args.gene;
    if (!gene)
        return err('gene is required (e.g., BRAF, TP53, KRAS)');
    const maxResults = Math.min(args.limit || 50, 500);
    const site = args.site;
    const params = {
        terms: gene,
        maxList: String(maxResults),
        sf: 'GeneName',
        df: DEFAULT_DISPLAY_FIELDS,
    };
    if (site) {
        params.q = `PrimarySite:${site}`;
    }
    const res = await nlm.get('', { params });
    const [total, codes, , displayData] = res.data;
    const mutations = displayData.map((row) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
    }));
    // Summarize mutation types
    const typeCounts = {};
    const siteCounts = {};
    for (const m of mutations) {
        typeCounts[m.mutation_type] = (typeCounts[m.mutation_type] || 0) + 1;
        siteCounts[m.primary_site] = (siteCounts[m.primary_site] || 0) + 1;
    }
    return txt({
        gene,
        total_mutations_found: total,
        showing: mutations.length,
        site_filter: site || 'none',
        mutation_type_summary: Object.entries(typeCounts)
            .map(([type, count]) => ({ type, count }))
            .sort((a, b) => b.count - a.count),
        site_summary: Object.entries(siteCounts)
            .map(([s, count]) => ({ site: s, count }))
            .sort((a, b) => b.count - a.count),
        mutations,
    });
}
/**
 * Look up a specific mutation by its COSMIC ID (e.g., COSM476).
 */
async function getMutation(args) {
    const mutationId = args.mutation_id;
    if (!mutationId)
        return err('mutation_id is required (e.g., COSM476)');
    const params = {
        terms: mutationId,
        maxList: '1',
        sf: 'MutationID',
        df: DEFAULT_DISPLAY_FIELDS,
        ef: 'AccessionNumber,GeneCDS_Length,HGNC_ID,MutationGenomePosition,MutationStrand,PubmedPMID',
    };
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    if (!displayData || displayData.length === 0) {
        return err(`Mutation ${mutationId} not found`);
    }
    const row = displayData[0];
    const extra = extraFields;
    return txt({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
        accession: extra?.AccessionNumber?.[0] || null,
        gene_cds_length: extra?.GeneCDS_Length?.[0] || null,
        hgnc_id: extra?.HGNC_ID?.[0] || null,
        genome_position: extra?.MutationGenomePosition?.[0] || null,
        strand: extra?.MutationStrand?.[0] || null,
        pubmed_id: extra?.PubmedPMID?.[0] || null,
    });
}
/**
 * Search mutations by tissue site and/or histology.
 */
async function searchBySite(args) {
    const site = args.site;
    const histology = args.histology;
    if (!site && !histology)
        return err('At least one of site or histology is required');
    const maxResults = Math.min(args.limit || 50, 500);
    const terms = [];
    if (site)
        terms.push(site);
    if (histology)
        terms.push(histology);
    const params = {
        terms: terms.join(' '),
        maxList: String(maxResults),
        sf: 'PrimarySite,PrimaryHistology',
        df: DEFAULT_DISPLAY_FIELDS,
    };
    // Additional gene filter
    const gene = args.gene;
    if (gene) {
        params.q = `GeneName:${gene}`;
    }
    const res = await nlm.get('', { params });
    const [total, codes, , displayData] = res.data;
    const mutations = displayData.map((row) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
    }));
    // Gene frequency in results
    const geneCounts = {};
    for (const m of mutations) {
        geneCounts[m.gene] = (geneCounts[m.gene] || 0) + 1;
    }
    return txt({
        site: site || 'any',
        histology: histology || 'any',
        gene_filter: gene || 'none',
        total_mutations_found: total,
        showing: mutations.length,
        top_mutated_genes: Object.entries(geneCounts)
            .map(([g, count]) => ({ gene: g, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 20),
        mutations,
    });
}
/**
 * Search mutations by amino acid change pattern (e.g., V600E, R175H).
 */
async function searchByMutationAA(args) {
    const mutation = args.mutation;
    if (!mutation)
        return err('mutation is required (amino acid change, e.g., V600E, R175H)');
    const maxResults = Math.min(args.limit || 50, 500);
    // The NLM API needs the p. prefix for AA search
    const searchTerm = mutation.startsWith('p.') ? mutation : `p.${mutation}`;
    const params = {
        terms: searchTerm,
        maxList: String(maxResults),
        sf: 'MutationAA',
        df: DEFAULT_DISPLAY_FIELDS,
        ef: 'MutationGenomePosition,PubmedPMID',
    };
    const gene = args.gene;
    if (gene) {
        params.q = `GeneName:${gene}`;
    }
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    const extra = extraFields;
    const mutations = displayData.map((row, i) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
        genome_position: extra?.MutationGenomePosition?.[i] || null,
        pubmed_id: extra?.PubmedPMID?.[i] || null,
    }));
    return txt({
        searched_mutation: searchTerm,
        gene_filter: gene || 'none',
        total_found: total,
        showing: mutations.length,
        mutations,
    });
}
/**
 * Search mutations by CDS (coding DNA sequence) change.
 */
async function searchByMutationCDS(args) {
    const mutation = args.mutation;
    if (!mutation)
        return err('mutation is required (CDS change, e.g., c.1799T>A)');
    const maxResults = Math.min(args.limit || 50, 500);
    const searchTerm = mutation.startsWith('c.') ? mutation : `c.${mutation}`;
    const params = {
        terms: searchTerm,
        maxList: String(maxResults),
        sf: 'MutationCDS',
        df: DEFAULT_DISPLAY_FIELDS,
        ef: 'MutationGenomePosition,PubmedPMID,AccessionNumber',
    };
    const gene = args.gene;
    if (gene) {
        params.q = `GeneName:${gene}`;
    }
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    const extra = extraFields;
    const mutations = displayData.map((row, i) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
        genome_position: extra?.MutationGenomePosition?.[i] || null,
        pubmed_id: extra?.PubmedPMID?.[i] || null,
        accession: extra?.AccessionNumber?.[i] || null,
    }));
    return txt({
        searched_cds_change: searchTerm,
        gene_filter: gene || 'none',
        total_found: total,
        showing: mutations.length,
        mutations,
    });
}
/**
 * Search by genomic position.
 */
async function searchByPosition(args) {
    const position = args.position;
    if (!position)
        return err('position is required (e.g., 7:140453136-140453136)');
    const maxResults = Math.min(args.limit || 50, 500);
    const params = {
        terms: position,
        maxList: String(maxResults),
        sf: 'MutationGenomePosition',
        df: DEFAULT_DISPLAY_FIELDS,
        ef: 'MutationGenomePosition,PubmedPMID,AccessionNumber',
    };
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    const extra = extraFields;
    const mutations = displayData.map((row, i) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
        genome_position: extra?.MutationGenomePosition?.[i] || null,
        pubmed_id: extra?.PubmedPMID?.[i] || null,
    }));
    return txt({
        searched_position: position,
        total_found: total,
        showing: mutations.length,
        mutations,
    });
}
/**
 * General free-text search across all COSMIC fields.
 */
async function searchFreeText(args) {
    const query = args.query;
    if (!query)
        return err('query is required');
    const maxResults = Math.min(args.limit || 50, 500);
    const params = {
        terms: query,
        maxList: String(maxResults),
        df: DEFAULT_DISPLAY_FIELDS,
        ef: 'MutationGenomePosition,PubmedPMID,AccessionNumber,HGNC_ID',
    };
    // Optional field-specific constraint
    const filter = args.filter;
    if (filter) {
        params.q = filter;
    }
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    const extra = extraFields;
    const mutations = displayData.map((row, i) => ({
        mutation_id: row[0],
        gene: row[1],
        mutation_cds: row[2],
        mutation_aa: row[3],
        primary_site: row[4],
        primary_histology: row[5],
        mutation_type: row[6],
        genome_position: extra?.MutationGenomePosition?.[i] || null,
        pubmed_id: extra?.PubmedPMID?.[i] || null,
    }));
    return txt({
        query,
        filter: filter || 'none',
        total_found: total,
        showing: mutations.length,
        mutations,
    });
}
/**
 * Get a COSMIC file download URL (authenticated).
 * The URL is valid for 1 hour.
 */
async function getFileDownloadUrl(args) {
    const filepath = args.filepath;
    if (!filepath)
        return err('filepath is required (e.g., GRCh38/cosmic/v100/CosmicMutantExportCensus.tsv.gz)');
    try {
        const res = await axios.get(`${COSMIC_BASE}/file_download/${filepath}`, {
            headers: {
                Authorization: `Basic ${COSMIC_BASIC_TOKEN}`,
            },
            timeout: 15000,
            maxRedirects: 0,
            validateStatus: (status) => status < 400 || status === 302,
        });
        // The API returns a JSON object with the download URL
        if (res.data && res.data.url) {
            return txt({
                filepath,
                download_url: res.data.url,
                note: 'URL is valid for approximately 1 hour',
            });
        }
        return txt({
            filepath,
            status: res.status,
            note: 'COSMIC file download requires an active registered account. The response did not include a download URL. You may need to download files manually from https://cancer.sanger.ac.uk/cosmic/download',
            available_files: [
                'GRCh38/cosmic/v100/CosmicMutantExportCensus.tsv.gz - Cancer Gene Census mutations',
                'GRCh38/cosmic/v100/CosmicCompleteTargetedScreensMutantExport.tsv.gz - Targeted screen mutations',
                'GRCh38/cosmic/v100/CosmicGenomeScreensMutantExport.tsv.gz - Genome screen mutations',
                'GRCh38/cosmic/v100/cancer_gene_census.csv - Cancer Gene Census list',
                'GRCh38/cosmic/v100/CosmicResistanceMutations.tsv.gz - Drug resistance mutations',
                'GRCh38/cosmic/v100/CosmicFusionExport.tsv.gz - Gene fusions',
                'GRCh38/cosmic/v100/CosmicBreakpointsExport.tsv.gz - Genomic breakpoints',
                'GRCh38/cosmic/v100/CosmicSample.tsv.gz - Sample information',
            ],
        });
    }
    catch (e) {
        const axErr = e;
        if (axErr.response?.status === 302) {
            return txt({
                filepath,
                note: 'COSMIC requires session-based authentication for file downloads. Use the COSMIC website at https://cancer.sanger.ac.uk/cosmic/download to download files manually.',
                available_files: [
                    'GRCh38/cosmic/v100/CosmicMutantExportCensus.tsv.gz',
                    'GRCh38/cosmic/v100/cancer_gene_census.csv',
                    'GRCh38/cosmic/v100/CosmicResistanceMutations.tsv.gz',
                    'GRCh38/cosmic/v100/CosmicFusionExport.tsv.gz',
                    'GRCh38/cosmic/v100/CosmicSample.tsv.gz',
                ],
            });
        }
        throw e;
    }
}
/**
 * Get gene mutation profile: summarizes all known mutations for a gene
 * with tissue distribution and mutation type breakdown.
 */
async function getGeneMutationProfile(args) {
    const gene = args.gene;
    if (!gene)
        return err('gene is required (e.g., BRAF, TP53, EGFR)');
    // Fetch up to 500 mutations to build a profile
    const params = {
        terms: gene,
        maxList: '500',
        sf: 'GeneName',
        df: 'MutationID,GeneName,MutationCDS,MutationAA,PrimarySite,PrimaryHistology,MutationDescription',
        ef: 'MutationGenomePosition',
    };
    const res = await nlm.get('', { params });
    const [total, codes, extraFields, displayData] = res.data;
    const extra = extraFields;
    // Build summaries
    const typeCounts = {};
    const siteCounts = {};
    const histologyCounts = {};
    const aaCounts = {};
    const cdsCounts = {};
    for (const row of displayData) {
        const mutType = row[6] || 'Unknown';
        const site = row[4] || 'Unknown';
        const histology = row[5] || 'Unknown';
        const aa = row[3] || 'Unknown';
        const cds = row[2] || 'Unknown';
        typeCounts[mutType] = (typeCounts[mutType] || 0) + 1;
        siteCounts[site] = (siteCounts[site] || 0) + 1;
        histologyCounts[histology] = (histologyCounts[histology] || 0) + 1;
        if (aa !== 'p.?' && aa !== 'Unknown') {
            aaCounts[aa] = (aaCounts[aa] || 0) + 1;
        }
        if (cds !== 'c.?' && cds !== 'Unknown') {
            cdsCounts[cds] = (cdsCounts[cds] || 0) + 1;
        }
    }
    const sortDesc = (obj) => Object.entries(obj)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    return txt({
        gene,
        total_mutations_in_cosmic: total,
        analyzed: displayData.length,
        mutation_types: sortDesc(typeCounts),
        top_tissue_sites: sortDesc(siteCounts).slice(0, 15),
        top_histologies: sortDesc(histologyCounts).slice(0, 15),
        top_amino_acid_changes: sortDesc(aaCounts).slice(0, 20),
        top_cds_changes: sortDesc(cdsCounts).slice(0, 20),
    });
}
/**
 * List available fields and provide usage guidance.
 */
async function listFields() {
    return txt({
        available_fields: ALL_FIELDS.map((f) => {
            const descriptions = {
                MutationID: 'Unique COSMIC mutation identifier (e.g., COSM476)',
                GeneName: 'HGNC gene symbol (e.g., BRAF, TP53)',
                MutationCDS: 'Coding DNA sequence change (e.g., c.1799T>A)',
                MutationAA: 'Amino acid change (e.g., p.V600E)',
                MutationDescription: 'Mutation type (Substitution - Missense, Deletion - Frameshift, etc.)',
                MutationGenomePosition: 'Genomic coordinates (e.g., 7:140453136-140453136)',
                MutationStrand: 'Positive or negative strand',
                PrimarySite: 'Primary tissue (e.g., lung, breast, skin, large_intestine)',
                PrimaryHistology: 'Histological classification (e.g., carcinoma, malignant_melanoma)',
                AccessionNumber: 'Transcript identifier (e.g., ENST00000288602)',
                GeneCDS_Length: 'Gene CDS length in base pairs',
                HGNC_ID: 'HGNC identifier for the gene',
                PubmedPMID: 'PubMed ID of the source publication',
                Site: 'Combined PrimarySite and PrimaryHistology',
                Name: 'Concatenation of AccessionNumber, GeneName, MutationCDS, MutationID',
            };
            return { field: f, description: descriptions[f] || '' };
        }),
        common_sites: [
            'lung', 'breast', 'large_intestine', 'skin', 'haematopoietic_and_lymphoid_tissue',
            'liver', 'stomach', 'prostate', 'kidney', 'thyroid', 'pancreas', 'ovary',
            'central_nervous_system', 'endometrium', 'bone', 'oesophagus', 'bladder',
        ],
        common_histologies: [
            'carcinoma', 'malignant_melanoma', 'lymphoid_neoplasm',
            'glioma', 'adenocarcinoma', 'leukaemia',
        ],
        note: 'Data sourced from NLM Clinical Tables COSMIC API (based on COSMIC v81). For the latest data, use get_file_download_url to access current COSMIC releases.',
    });
}
// ---------------------------------------------------------------------------
// Server setup
// ---------------------------------------------------------------------------
const METHODS = [
    'search_by_gene',
    'get_mutation',
    'search_by_site',
    'search_by_mutation_aa',
    'search_by_mutation_cds',
    'search_by_position',
    'search_free_text',
    'get_gene_mutation_profile',
    'get_file_download_url',
    'list_fields',
];
const server = new Server({ name: 'cosmic-server', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
        {
            name: 'cosmic_data',
            description: 'Query the COSMIC (Catalogue of Somatic Mutations in Cancer) database for somatic mutations across cancer types. Search by gene, mutation, tissue site, genomic position, or COSMIC ID. Choose a method and supply its parameters.',
            inputSchema: {
                type: 'object',
                properties: {
                    method: {
                        type: 'string',
                        enum: METHODS,
                        description: [
                            'search_by_gene - Find all mutations for a gene, optionally filtered by tissue site',
                            'get_mutation - Look up a specific mutation by COSMIC ID (e.g., COSM476)',
                            'search_by_site - Find mutations by tissue site and/or histology',
                            'search_by_mutation_aa - Search by amino acid change (e.g., V600E, R175H)',
                            'search_by_mutation_cds - Search by CDS change (e.g., c.1799T>A)',
                            'search_by_position - Search by genomic position (e.g., 7:140453136-140453136)',
                            'search_free_text - General free-text search across all fields',
                            'get_gene_mutation_profile - Comprehensive mutation profile for a gene with tissue and type breakdowns',
                            'get_file_download_url - Get authenticated download URL for COSMIC bulk data files',
                            'list_fields - List all searchable fields, common tissue sites, and histologies',
                        ].join('\n'),
                    },
                    gene: {
                        type: 'string',
                        description: 'Gene symbol (e.g., BRAF, TP53, KRAS, EGFR). Used by search_by_gene, get_gene_mutation_profile, and as optional filter for search_by_site, search_by_mutation_aa, search_by_mutation_cds.',
                    },
                    mutation_id: {
                        type: 'string',
                        description: 'COSMIC mutation ID (e.g., COSM476). For get_mutation.',
                    },
                    mutation: {
                        type: 'string',
                        description: 'Mutation change string. For search_by_mutation_aa: amino acid change (e.g., V600E). For search_by_mutation_cds: CDS change (e.g., c.1799T>A).',
                    },
                    site: {
                        type: 'string',
                        description: 'Primary tissue site (e.g., lung, breast, skin, large_intestine). For search_by_gene and search_by_site.',
                    },
                    histology: {
                        type: 'string',
                        description: 'Histological classification (e.g., carcinoma, malignant_melanoma). For search_by_site.',
                    },
                    position: {
                        type: 'string',
                        description: 'Genomic position (e.g., 7:140453136-140453136). For search_by_position.',
                    },
                    query: {
                        type: 'string',
                        description: 'Free-text search query. For search_free_text.',
                    },
                    filter: {
                        type: 'string',
                        description: 'Elasticsearch query string for additional filtering (e.g., "GeneName:BRAF AND PrimarySite:lung"). For search_free_text.',
                    },
                    filepath: {
                        type: 'string',
                        description: 'COSMIC file path for download (e.g., GRCh38/cosmic/v100/cancer_gene_census.csv). For get_file_download_url.',
                    },
                    limit: {
                        type: 'integer',
                        description: 'Maximum number of results to return (default: 50, max: 500).',
                    },
                },
                required: ['method'],
            },
        },
    ],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== 'cosmic_data') {
        return err(`Unknown tool: ${request.params.name}`);
    }
    const args = (request.params.arguments ?? {});
    const method = args.method;
    try {
        switch (method) {
            case 'search_by_gene':
                return await searchByGene(args);
            case 'get_mutation':
                return await getMutation(args);
            case 'search_by_site':
                return await searchBySite(args);
            case 'search_by_mutation_aa':
                return await searchByMutationAA(args);
            case 'search_by_mutation_cds':
                return await searchByMutationCDS(args);
            case 'search_by_position':
                return await searchByPosition(args);
            case 'search_free_text':
                return await searchFreeText(args);
            case 'get_gene_mutation_profile':
                return await getGeneMutationProfile(args);
            case 'get_file_download_url':
                return await getFileDownloadUrl(args);
            case 'list_fields':
                return await listFields();
            default:
                return err(`Unknown method: ${method}. Valid: ${METHODS.join(', ')}`);
        }
    }
    catch (e) {
        const axErr = e;
        if (axErr.response) {
            return err(`API ${axErr.response.status}: ${axErr.response.statusText}`);
        }
        return err(e instanceof Error ? e.message : String(e));
    }
});
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('COSMIC MCP Server running on stdio');
}
main().catch((e) => {
    console.error('Server error:', e);
    process.exit(1);
});
