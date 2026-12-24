import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateBatteryPassport,
  generateRecommendations,
} from '../src/utils/batteryPassport.ts';

// Synthetic record; no production or customer data.
function launchRecord() {
  return {
    identity: {
      name: 'Synthetic industrial battery', manufacturer: 'Example',
      application: 'Marine ESS', category: 'Industrial', chemistry: 'LFP / LiFePO4',
      nominalVoltage: 100, nominalCapacity: 100, energyCapacity: 10,
      manufacturingDate: '2026-12', countryOfManufacture: 'Example', serialNumber: 'DEMO-01',
    },
    performance: {
      ratedCycleLife: 5000, currentCycleCount: 0, sohPercent: 100,
      roundTripEfficiency: 95, tempMin: 0, tempMax: 40,
      recommendedDoD: 80, warrantyYears: 5, expectedServiceLife: 10,
    },
    lifecycle: {
      commissioningDate: '2026-12', applicationProfile: 'Synthetic use case',
      averageCRate: 0.2, maxDischargeCurrent: 100, maxChargeCurrent: 100,
      averageTemp: 25, thermalEvents: 0, safetyIncidents: 0, maintenanceStatus: 'Nominal',
    },
    sustainability: {
      carbonFootprint: null, carbonFootprintUnit: 'Unknown', carbonFootprintMethod: '',
      recycledContentAvailable: true, criticalMaterialsDeclared: true,
      supplierTraceability: true, recyclingInstructionsAvailable: true, secondLifeSuitability: 'High',
    },
    documentation: {
      technicalDatasheet: true, declarationOfConformity: true, safetyManual: true,
      transportCertification: true, bmsDataExport: true, carbonFootprintDeclaration: false,
      materialCompositionDeclaration: true, endOfLifeInstructions: true,
    },
  };
}

test('otherwise complete launch record has no critical carbon gap and is ready for review', () => {
  const result = generateBatteryPassport(launchRecord());
  assert.equal(result.completenessScore, 100);
  assert.equal(result.complianceReadiness, 'High');
  assert.equal(result.status, 'Ready for Review');
  assert.deepEqual(result.missingCriticalFields, []);
  assert.ok(result.recommendations.some(rec => rec.startsWith('Plan for later:')));
});

test('provided carbon data cannot change launch score, tier or status', () => {
  const record = launchRecord();
  const before = generateBatteryPassport(record);
  record.sustainability.carbonFootprint = 65;
  record.sustainability.carbonFootprintUnit = 'kg CO2e/kWh';
  record.sustainability.carbonFootprintMethod = 'Example method';
  record.documentation.carbonFootprintDeclaration = true;
  const after = generateBatteryPassport(record);
  for (const key of ['completenessScore', 'complianceReadiness', 'status'])
    assert.equal(after[key], before[key]);
  assert.deepEqual(after.missingCriticalFields, before.missingCriticalFields);
  assert.ok(!after.recommendations.some(rec => rec.startsWith('Plan for later:')));
});

test('existing critical non-carbon gaps still block ready for review', () => {
  const record = launchRecord();
  record.sustainability.supplierTraceability = false;
  const result = generateBatteryPassport(record);
  assert.equal(result.complianceReadiness, 'Low');
  assert.equal(result.status, 'Partial');
  assert.deepEqual(result.missingCriticalFields, ['Supplier Traceability Declaration']);
});

test('incomplete core record is not marked ready by optional carbon data', () => {
  const record = { identity: {}, performance: {}, lifecycle: {},
    sustainability: { carbonFootprint: 65, carbonFootprintMethod: 'Example method', carbonFootprintUnit: 'kg CO2e/kWh' },
    documentation: { carbonFootprintDeclaration: true } };
  const result = generateBatteryPassport(record);
  assert.equal(result.completenessScore, 0);
  assert.equal(result.complianceReadiness, 'Low');
  assert.equal(result.status, 'Draft');
});

test('invalid supplied carbon data is still warned about, not required for score', () => {
  const record = launchRecord();
  record.sustainability.carbonFootprint = -1;
  const result = generateBatteryPassport(record);
  assert.equal(result.completenessScore, 100);
  assert.ok(result.warnings.some(w => w.includes('Carbon Footprint Value')));
});

test('later-planning recommendation is available in all three page languages', () => {
  const record = launchRecord();
  const result = generateBatteryPassport(record);
  for (const [lang, prefix] of [['en', 'Plan for later:'], ['pt', 'Planeje para depois:'], ['zh', '后续规划：']]) {
    assert.ok(generateRecommendations(record, result, lang).some(rec => rec.startsWith(prefix)));
  }
});
