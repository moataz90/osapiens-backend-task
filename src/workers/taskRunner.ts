import { Repository } from 'typeorm';
import { Task } from '../models/Task';
import { getJobForTaskType } from '../jobs/JobFactory';
import {WorkflowStatus} from "../workflows/WorkflowFactory";
import {Workflow} from "../models/Workflow";
import {Result} from "../models/Result";

export enum TaskStatus {
    Queued = 'queued',
    InProgress = 'in_progress',
    Completed = 'completed',
    Failed = 'failed'
}

export class TaskRunner {
    constructor(
        private taskRepository: Repository<Task>,
    ) {}

    /**
     * Runs the appropriate job based on the task's type, managing the task's status.
     * @param task - The task entity that determines which job to run.
     * @throws If the job fails, it rethrows the error.
     */
    async run(task: Task): Promise<void> {
        const taskEntity = await this.taskRepository.findOne({
            where: { taskId: task.taskId },
            relations: ['workflow', 'dependency']
        });

        if (!taskEntity) {
            return;
        }

        if (taskEntity.dependency) {
            if (taskEntity.dependency.status !== TaskStatus.Completed) {
                if (taskEntity.dependency.status === TaskStatus.Failed) {
                    taskEntity.status = TaskStatus.Failed;
                    taskEntity.progress = `dependency ${taskEntity.dependency.taskId} failed`;
                } else {
                    taskEntity.status = TaskStatus.Queued;
                    taskEntity.progress = `waiting for dependency ${taskEntity.dependency.taskId}`;
                }
                await this.taskRepository.save(taskEntity);
                return;
            }
        }

        taskEntity.status = TaskStatus.InProgress;
        taskEntity.progress = 'starting job...';
        await this.taskRepository.save(taskEntity);
        const job = getJobForTaskType(taskEntity.taskType);

        try {
            console.log(`Starting job ${taskEntity.taskType} for task ${taskEntity.taskId}...`);
            const resultRepository = this.taskRepository.manager.getRepository(Result);
            if (taskEntity.dependency?.resultId) {
                const dependencyResult = await resultRepository.findOne({
                    where: { resultId: taskEntity.dependency.resultId }
                });

                if (dependencyResult?.data) {
                    (taskEntity as Task & { dependencyOutput?: any }).dependencyOutput = JSON.parse(dependencyResult.data);
                }
            }

            const taskResult = await job.run(taskEntity);
            console.log(`Job ${taskEntity.taskType} for task ${taskEntity.taskId} completed successfully.`);
            const result = new Result();
            result.taskId = taskEntity.taskId!;
            result.data = JSON.stringify(taskResult || {});
            await resultRepository.save(result);
            taskEntity.resultId = result.resultId!;
            taskEntity.output = JSON.stringify(taskResult || {});
            taskEntity.status = TaskStatus.Completed;
            taskEntity.progress = null;
            await this.taskRepository.save(taskEntity);

        } catch (error: any) {
            console.error(`Error running job ${taskEntity.taskType} for task ${taskEntity.taskId}:`, error);

            taskEntity.status = TaskStatus.Failed;
            taskEntity.output = JSON.stringify({ error: error?.message || 'Task failed' });
            taskEntity.progress = null;
            await this.taskRepository.save(taskEntity);

            throw error;
        }

        const workflowRepository = this.taskRepository.manager.getRepository(Workflow);
        const currentWorkflow = await workflowRepository.findOne({ where: { workflowId: taskEntity.workflow.workflowId }, relations: ['tasks'] });

        if (currentWorkflow) {
            const allCompleted = currentWorkflow.tasks.every(t => t.status === TaskStatus.Completed);
            const anyFailed = currentWorkflow.tasks.some(t => t.status === TaskStatus.Failed);

            if (anyFailed) {
                currentWorkflow.status = WorkflowStatus.Failed;
            } else if (allCompleted) {
                currentWorkflow.status = WorkflowStatus.Completed;
            } else {
                currentWorkflow.status = WorkflowStatus.InProgress;
            }

            if (currentWorkflow.status === WorkflowStatus.Completed || currentWorkflow.status === WorkflowStatus.Failed) {
                const taskSummaries = currentWorkflow.tasks.map((workflowTask) => {
                    let parsedOutput: unknown = null;
                    if (workflowTask.output) {
                        try {
                            parsedOutput = JSON.parse(workflowTask.output);
                        } catch {
                            parsedOutput = workflowTask.output;
                        }
                    }

                    const summary: {
                        taskId: string;
                        taskType: string;
                        stepNumber: number;
                        status: TaskStatus;
                        output: unknown;
                        error?: string;
                    } = {
                        taskId: workflowTask.taskId,
                        taskType: workflowTask.taskType,
                        stepNumber: workflowTask.stepNumber,
                        status: workflowTask.status,
                        output: parsedOutput
                    };

                    if (workflowTask.status === TaskStatus.Failed) {
                        const extractedError =
                            typeof parsedOutput === 'object' && parsedOutput !== null && 'error' in parsedOutput
                                ? String((parsedOutput as { error?: unknown }).error || 'Task failed')
                                : 'Task failed';
                        summary.error = extractedError;
                    }

                    return summary;
                });

                const completedCount = taskSummaries.filter((item) => item.status === TaskStatus.Completed).length;
                const failedCount = taskSummaries.filter((item) => item.status === TaskStatus.Failed).length;

                currentWorkflow.finalResult = JSON.stringify({
                    workflowId: currentWorkflow.workflowId,
                    status: currentWorkflow.status,
                    summary: {
                        totalTasks: taskSummaries.length,
                        completedTasks: completedCount,
                        failedTasks: failedCount
                    },
                    tasks: taskSummaries
                });
            }

            await workflowRepository.save(currentWorkflow);
        }
    }
}