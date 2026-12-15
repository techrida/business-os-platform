import type {
  ProjectProfitabilityDto,
  ProjectProfitabilityExportBody,
  ProjectProfitabilityQuery,
} from '@bos/contracts';
import { Injectable } from '@nestjs/common';

@Injectable()
export class ProjectProfitabilityService {
  async report(_query: ProjectProfitabilityQuery): Promise<ProjectProfitabilityDto> {
    throw new Error('Project profitability report is not implemented yet');
  }

  async exportReport(_body: ProjectProfitabilityExportBody): Promise<ProjectProfitabilityDto> {
    throw new Error('Project profitability export is not implemented yet');
  }
}
