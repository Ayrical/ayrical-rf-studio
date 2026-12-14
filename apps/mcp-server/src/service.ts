import { AttachmentService } from "./attachment-service.js";
import { CatalogService } from "./catalog-service.js";
import { ClimateService } from "./climate-service.js";
import { ImportService } from "./import-service.js";
import { PmpService } from "./pmp-service.js";
import type { ConnectionScope } from "./policy.js";
import { ProjectHistoryService } from "./project-history-service.js";
import { ProjectReportService } from "./project-report-service.js";
import type { ProjectRepository } from "./repository.js";
import { RfService } from "./rf-service.js";
import { ScenarioService } from "./scenario-service.js";
import { ServiceContext } from "./service-runtime.js";
import type { ServiceOptions } from "./service-types.js";
import { TopologyService } from "./topology-service.js";

export * from "./service-types.js";

/**
 * Stable public facade for the MCP domain API.
 *
 * Feature implementations are composed explicitly so each module owns one
 * authorization boundary without changing the service's existing call surface.
 */
export class PlannerMcpService {
  readonly repository: ProjectRepository;
  readonly scope: ConnectionScope;

  readonly lookupClimateGrid: ClimateService["lookupClimateGrid"];
  readonly getProject: ProjectHistoryService["getProject"];
  readonly validateProject: ProjectHistoryService["validateProject"];
  readonly listTransactions: ProjectHistoryService["listTransactions"];
  readonly getTransaction: ProjectHistoryService["getTransaction"];
  readonly listNamedRevisions: ProjectHistoryService["listNamedRevisions"];
  readonly getNamedRevision: ProjectHistoryService["getNamedRevision"];
  readonly compareProjectRevisions: ProjectHistoryService["compareProjectRevisions"];
  readonly compareNamedRevisions: ProjectHistoryService["compareNamedRevisions"];
  readonly createNamedRevision: ProjectHistoryService["createNamedRevision"];
  readonly revertTransaction: ProjectHistoryService["revertTransaction"];
  readonly listScenarios: ScenarioService["listScenarios"];
  readonly getScenario: ScenarioService["getScenario"];
  readonly compareScenarios: ScenarioService["compareScenarios"];
  readonly createScenario: ScenarioService["createScenario"];
  readonly previewScenarioMerge: ScenarioService["previewScenarioMerge"];
  readonly mergeScenario: ScenarioService["mergeScenario"];
  readonly cloneScenario: ScenarioService["cloneScenario"];
  readonly restoreScenarioFromRevision: ScenarioService["restoreScenarioFromRevision"];
  readonly updateScenario: ScenarioService["updateScenario"];
  readonly archiveScenario: ScenarioService["archiveScenario"];

  readonly listSites: TopologyService["listSites"];
  readonly getSite: TopologyService["getSite"];
  readonly createSite: TopologyService["createSite"];
  readonly updateSite: TopologyService["updateSite"];
  readonly deleteSite: TopologyService["deleteSite"];
  readonly listDevices: TopologyService["listDevices"];
  readonly getDevice: TopologyService["getDevice"];
  readonly createDevice: TopologyService["createDevice"];
  readonly updateDevice: TopologyService["updateDevice"];
  readonly deleteDevice: TopologyService["deleteDevice"];
  readonly listInterfaces: TopologyService["listInterfaces"];
  readonly getInterface: TopologyService["getInterface"];
  readonly createInterface: TopologyService["createInterface"];
  readonly updateInterface: TopologyService["updateInterface"];
  readonly deleteInterface: TopologyService["deleteInterface"];
  readonly listIpPrefixes: TopologyService["listIpPrefixes"];
  readonly getIpPrefix: TopologyService["getIpPrefix"];
  readonly createIpPrefix: TopologyService["createIpPrefix"];
  readonly updateIpPrefix: TopologyService["updateIpPrefix"];
  readonly deleteIpPrefix: TopologyService["deleteIpPrefix"];
  readonly listIpAddresses: TopologyService["listIpAddresses"];
  readonly getIpAddress: TopologyService["getIpAddress"];
  readonly createIpAddress: TopologyService["createIpAddress"];
  readonly updateIpAddress: TopologyService["updateIpAddress"];
  readonly deleteIpAddress: TopologyService["deleteIpAddress"];
  readonly listRfLinks: TopologyService["listRfLinks"];
  readonly getRfLink: TopologyService["getRfLink"];
  readonly createRfLink: TopologyService["createRfLink"];
  readonly updateRfLink: TopologyService["updateRfLink"];
  readonly deleteRfLink: TopologyService["deleteRfLink"];

  readonly calculateStoredRfLink: RfService["calculateStoredRfLink"];
  readonly listPmpEvaluations: PmpService["listPmpEvaluations"];
  readonly getPmpEvaluation: PmpService["getPmpEvaluation"];
  readonly evaluatePmpSector: PmpService["evaluatePmpSector"];
  readonly listRfDesigns: RfService["listRfDesigns"];
  readonly getRfDesign: RfService["getRfDesign"];
  readonly createRfDesign: RfService["createRfDesign"];
  readonly updateRfDesign: RfService["updateRfDesign"];
  readonly listRfCalculations: RfService["listRfCalculations"];
  readonly getRfCalculation: RfService["getRfCalculation"];
  readonly calculateAndPersistScalarLinkBudget: RfService["calculateAndPersistScalarLinkBudget"];
  readonly calculateAndPersistStoredLinkFspl: RfService["calculateAndPersistStoredLinkFspl"];
  readonly calculateLink: RfService["calculateLink"];
  readonly getItmEngineCapability: RfService["getItmEngineCapability"];
  readonly calculateItmPointToPoint: RfService["calculateItmPointToPoint"];
  readonly calculateGaseousAttenuation: RfService["calculateGaseousAttenuation"];
  readonly calculateRainAttenuation: RfService["calculateRainAttenuation"];
  readonly calculatePropagationOutage: RfService["calculatePropagationOutage"];
  readonly calculateMultipathOutage: RfService["calculateMultipathOutage"];
  readonly calculateAverageTerrainDiffraction: RfService["calculateAverageTerrainDiffraction"];
  readonly calculateTerrestrialClutter: RfService["calculateTerrestrialClutter"];
  readonly analyzeTerrainPackage: RfService["analyzeTerrainPackage"];
  readonly sweepTerrainHeights: RfService["sweepTerrainHeights"];
  readonly evaluateCoverage: RfService["evaluateCoverage"];

  readonly selectRadios: CatalogService["selectRadios"];
  readonly listManufacturerPlaceholders: CatalogService["listManufacturerPlaceholders"];
  readonly listEquipment: CatalogService["listEquipment"];
  readonly getEquipment: CatalogService["getEquipment"];
  readonly createEquipmentDraft: CatalogService["createEquipmentDraft"];
  readonly updateEquipmentDraft: CatalogService["updateEquipmentDraft"];
  readonly validateEquipmentRecord: CatalogService["validateEquipmentRecord"];
  readonly transitionEquipmentRecord: CatalogService["transitionEquipmentRecord"];
  readonly previewAntennaPattern: CatalogService["previewAntennaPattern"];
  readonly importAntennaPattern: CatalogService["importAntennaPattern"];

  readonly exportProjectPackage: ProjectReportService["exportProjectPackage"];
  readonly generatePtpAssessment: ProjectReportService["generatePtpAssessment"];
  readonly generateBomReport: ProjectReportService["generateBomReport"];
  readonly generateUsLicensingWorksheet: ProjectReportService["generateUsLicensingWorksheet"];
  readonly generateAcceptanceTestPackage: ProjectReportService["generateAcceptanceTestPackage"];
  readonly generateCapacityReport: ProjectReportService["generateCapacityReport"];

  readonly inspectImport: ImportService["inspectImport"];
  readonly previewImport: ImportService["previewImport"];
  readonly applyImport: ImportService["applyImport"];
  readonly importProjectPackage: ImportService["importProjectPackage"];
  readonly addAttachment: AttachmentService["addAttachment"];
  readonly listAttachments: AttachmentService["listAttachments"];
  readonly getAttachment: AttachmentService["getAttachment"];
  readonly removeAttachment: AttachmentService["removeAttachment"];

  constructor(options: ServiceOptions) {
    const context = new ServiceContext(options.repository, options.scope, {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.actorType === undefined ? {} : { actorType: options.actorType }),
      ...(options.provenanceMethod === undefined
        ? {}
        : { provenanceMethod: options.provenanceMethod }),
      ...(options.provenanceSource === undefined
        ? {}
        : { provenanceSource: options.provenanceSource }),
    });
    const climate = new ClimateService(context);
    const projects = new ProjectHistoryService(context);
    const scenarios = new ScenarioService(context);
    const topology = new TopologyService(context);
    const rf = new RfService(context);
    const pmp = new PmpService(context);
    const catalog = new CatalogService(context);
    const reports = new ProjectReportService(context);
    const imports = new ImportService(context);
    const attachments = new AttachmentService(context);

    this.repository = options.repository;
    this.scope = options.scope;

    this.lookupClimateGrid = climate.lookupClimateGrid.bind(climate);
    this.getProject = projects.getProject.bind(projects);
    this.validateProject = projects.validateProject.bind(projects);
    this.listTransactions = projects.listTransactions.bind(projects);
    this.getTransaction = projects.getTransaction.bind(projects);
    this.listNamedRevisions = projects.listNamedRevisions.bind(projects);
    this.getNamedRevision = projects.getNamedRevision.bind(projects);
    this.compareProjectRevisions = projects.compareProjectRevisions.bind(projects);
    this.compareNamedRevisions = projects.compareNamedRevisions.bind(projects);
    this.createNamedRevision = projects.createNamedRevision.bind(projects);
    this.revertTransaction = projects.revertTransaction.bind(projects);
    this.listScenarios = scenarios.listScenarios.bind(scenarios);
    this.getScenario = scenarios.getScenario.bind(scenarios);
    this.compareScenarios = scenarios.compareScenarios.bind(scenarios);
    this.createScenario = scenarios.createScenario.bind(scenarios);
    this.previewScenarioMerge = scenarios.previewScenarioMerge.bind(scenarios);
    this.mergeScenario = scenarios.mergeScenario.bind(scenarios);
    this.cloneScenario = scenarios.cloneScenario.bind(scenarios);
    this.restoreScenarioFromRevision = scenarios.restoreScenarioFromRevision.bind(scenarios);
    this.updateScenario = scenarios.updateScenario.bind(scenarios);
    this.archiveScenario = scenarios.archiveScenario.bind(scenarios);

    this.listSites = topology.listSites.bind(topology);
    this.getSite = topology.getSite.bind(topology);
    this.createSite = topology.createSite.bind(topology);
    this.updateSite = topology.updateSite.bind(topology);
    this.deleteSite = topology.deleteSite.bind(topology);
    this.listDevices = topology.listDevices.bind(topology);
    this.getDevice = topology.getDevice.bind(topology);
    this.createDevice = topology.createDevice.bind(topology);
    this.updateDevice = topology.updateDevice.bind(topology);
    this.deleteDevice = topology.deleteDevice.bind(topology);
    this.listInterfaces = topology.listInterfaces.bind(topology);
    this.getInterface = topology.getInterface.bind(topology);
    this.createInterface = topology.createInterface.bind(topology);
    this.updateInterface = topology.updateInterface.bind(topology);
    this.deleteInterface = topology.deleteInterface.bind(topology);
    this.listIpPrefixes = topology.listIpPrefixes.bind(topology);
    this.getIpPrefix = topology.getIpPrefix.bind(topology);
    this.createIpPrefix = topology.createIpPrefix.bind(topology);
    this.updateIpPrefix = topology.updateIpPrefix.bind(topology);
    this.deleteIpPrefix = topology.deleteIpPrefix.bind(topology);
    this.listIpAddresses = topology.listIpAddresses.bind(topology);
    this.getIpAddress = topology.getIpAddress.bind(topology);
    this.createIpAddress = topology.createIpAddress.bind(topology);
    this.updateIpAddress = topology.updateIpAddress.bind(topology);
    this.deleteIpAddress = topology.deleteIpAddress.bind(topology);
    this.listRfLinks = topology.listRfLinks.bind(topology);
    this.getRfLink = topology.getRfLink.bind(topology);
    this.createRfLink = topology.createRfLink.bind(topology);
    this.updateRfLink = topology.updateRfLink.bind(topology);
    this.deleteRfLink = topology.deleteRfLink.bind(topology);

    this.calculateStoredRfLink = rf.calculateStoredRfLink.bind(rf);
    this.listPmpEvaluations = pmp.listPmpEvaluations.bind(pmp);
    this.getPmpEvaluation = pmp.getPmpEvaluation.bind(pmp);
    this.evaluatePmpSector = pmp.evaluatePmpSector.bind(pmp);
    this.listRfDesigns = rf.listRfDesigns.bind(rf);
    this.getRfDesign = rf.getRfDesign.bind(rf);
    this.createRfDesign = rf.createRfDesign.bind(rf);
    this.updateRfDesign = rf.updateRfDesign.bind(rf);
    this.listRfCalculations = rf.listRfCalculations.bind(rf);
    this.getRfCalculation = rf.getRfCalculation.bind(rf);
    this.calculateAndPersistScalarLinkBudget = rf.calculateAndPersistScalarLinkBudget.bind(rf);
    this.calculateAndPersistStoredLinkFspl = rf.calculateAndPersistStoredLinkFspl.bind(rf);
    this.calculateLink = rf.calculateLink.bind(rf);
    this.getItmEngineCapability = rf.getItmEngineCapability.bind(rf);
    this.calculateItmPointToPoint = rf.calculateItmPointToPoint.bind(rf);
    this.calculateGaseousAttenuation = rf.calculateGaseousAttenuation.bind(rf);
    this.calculateRainAttenuation = rf.calculateRainAttenuation.bind(rf);
    this.calculatePropagationOutage = rf.calculatePropagationOutage.bind(rf);
    this.calculateMultipathOutage = rf.calculateMultipathOutage.bind(rf);
    this.calculateAverageTerrainDiffraction = rf.calculateAverageTerrainDiffraction.bind(rf);
    this.calculateTerrestrialClutter = rf.calculateTerrestrialClutter.bind(rf);
    this.analyzeTerrainPackage = rf.analyzeTerrainPackage.bind(rf);
    this.sweepTerrainHeights = rf.sweepTerrainHeights.bind(rf);
    this.evaluateCoverage = rf.evaluateCoverage.bind(rf);

    this.selectRadios = catalog.selectRadios.bind(catalog);
    this.listManufacturerPlaceholders = catalog.listManufacturerPlaceholders.bind(catalog);
    this.listEquipment = catalog.listEquipment.bind(catalog);
    this.getEquipment = catalog.getEquipment.bind(catalog);
    this.createEquipmentDraft = catalog.createEquipmentDraft.bind(catalog);
    this.updateEquipmentDraft = catalog.updateEquipmentDraft.bind(catalog);
    this.validateEquipmentRecord = catalog.validateEquipmentRecord.bind(catalog);
    this.transitionEquipmentRecord = catalog.transitionEquipmentRecord.bind(catalog);
    this.previewAntennaPattern = catalog.previewAntennaPattern.bind(catalog);
    this.importAntennaPattern = catalog.importAntennaPattern.bind(catalog);

    this.exportProjectPackage = reports.exportProjectPackage.bind(reports);
    this.generatePtpAssessment = reports.generatePtpAssessment.bind(reports);
    this.generateBomReport = reports.generateBomReport.bind(reports);
    this.generateUsLicensingWorksheet = reports.generateUsLicensingWorksheet.bind(reports);
    this.generateAcceptanceTestPackage = reports.generateAcceptanceTestPackage.bind(reports);
    this.generateCapacityReport = reports.generateCapacityReport.bind(reports);

    this.inspectImport = imports.inspectImport.bind(imports);
    this.previewImport = imports.previewImport.bind(imports);
    this.applyImport = imports.applyImport.bind(imports);
    this.importProjectPackage = imports.importProjectPackage.bind(imports);
    this.addAttachment = attachments.addAttachment.bind(attachments);
    this.listAttachments = attachments.listAttachments.bind(attachments);
    this.getAttachment = attachments.getAttachment.bind(attachments);
    this.removeAttachment = attachments.removeAttachment.bind(attachments);
  }
}
