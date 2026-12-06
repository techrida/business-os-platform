// People lane (P7): the people.daily processor and scheduler, filled by H02. Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { Module } from '@nestjs/common';

@Module({})
export class EmployeesWorkerModule {}
