import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { DataSource } from 'typeorm';
import { Workflow } from '../models/Workflow';
import { Task } from '../models/Task';
import {TaskStatus} from "../workers/taskRunner";

export enum WorkflowStatus {
    Initial = 'initial',
    InProgress = 'in_progress',
    Completed = 'completed',
    Failed = 'failed'
}

interface WorkflowStep {
    taskType: string;
    stepNumber: number;
    dependsOn?: number | string;
}

interface WorkflowDefinition {
    name: string;
    steps: WorkflowStep[];
}

export class WorkflowFactory {
    constructor(private dataSource: DataSource) {}

    /**
     * Creates a workflow by reading a YAML file and constructing the Workflow and Task entities.
     * @param filePath - Path to the YAML file.
     * @param clientId - Client identifier for the workflow.
     * @param geoJson - The geoJson data string for tasks (customize as needed).
     * @returns A promise that resolves to the created Workflow.
     */
    async createWorkflowFromYAML(filePath: string, clientId: string, geoJson: string): Promise<Workflow> {
        const fileContent = fs.readFileSync(filePath, 'utf8');
        const workflowDef = yaml.load(fileContent) as WorkflowDefinition;
        const workflowRepository = this.dataSource.getRepository(Workflow);
        const taskRepository = this.dataSource.getRepository(Task);
        const workflow = new Workflow();

        workflow.clientId = clientId;
        workflow.status = WorkflowStatus.Initial;

        const savedWorkflow = await workflowRepository.save(workflow);

        const tasks: Task[] = workflowDef.steps.map(step => {
            const task = new Task();
            task.clientId = clientId;
            task.geoJson = geoJson;
            task.status = TaskStatus.Queued;
            task.taskType = step.taskType;
            task.stepNumber = step.stepNumber;
            task.workflow = savedWorkflow;
            return task;
        });

        await taskRepository.save(tasks);

        const taskByStepNumber = new Map<number, Task>();
        const taskByType = new Map<string, Task[]>();

        tasks.forEach((task) => {
            taskByStepNumber.set(task.stepNumber, task);
            const sameTypeTasks = taskByType.get(task.taskType) || [];
            sameTypeTasks.push(task);
            taskByType.set(task.taskType, sameTypeTasks);
        });

        for (let i = 0; i < workflowDef.steps.length; i++) {
            const step = workflowDef.steps[i];
            if (!step.dependsOn) {
                continue;
            }

            const currentTask = tasks[i];
            let dependencyTask: Task | undefined;

            if (typeof step.dependsOn === 'number') {
                dependencyTask = taskByStepNumber.get(step.dependsOn);
            } else {
                dependencyTask = (taskByType.get(step.dependsOn) || [])[0];
            }

            if (!dependencyTask) {
                throw new Error(
                    `Invalid dependsOn value '${step.dependsOn}' for stepNumber ${step.stepNumber}`
                );
            }

            currentTask.dependency = dependencyTask;
        }

        await taskRepository.save(tasks);

        return savedWorkflow;
    }
}