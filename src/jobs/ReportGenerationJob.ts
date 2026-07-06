import { Job } from './Job';
import { Task } from '../models/Task';
import { AppDataSource } from '../data-source';
import { TaskStatus } from '../workers/taskRunner';

function safeParseOutput(output?: string | null): unknown {
    if (!output) {
        return null;
    }

    try {
        return JSON.parse(output);
    } catch {
        return output;
    }
}

export class ReportGenerationJob implements Job {
    async run(task: Task): Promise<{
        workflowId: string;
        tasks: Array<{ taskId: string; type: string; status: string; output: unknown; error?: string }>;
        finalReport: string;
    }> {
        console.log(`Generating report for task ${task.taskId}...`);

        const taskRepository = AppDataSource.getRepository(Task);
        const workflowTasks = await taskRepository.find({
            where: { workflow: { workflowId: task.workflow.workflowId } },
            relations: ['workflow'],
            order: { stepNumber: 'ASC' }
        });

        const precedingTasks = workflowTasks.filter(
            (workflowTask) => workflowTask.stepNumber < task.stepNumber
        );

        const unfinishedTasks = precedingTasks.filter(
            (workflowTask) => workflowTask.status === TaskStatus.Queued || workflowTask.status === TaskStatus.InProgress
        );

        if (unfinishedTasks.length > 0) {
            throw new Error('Cannot generate report until all preceding tasks are finished.');
        }

        const taskSummaries = precedingTasks.map((workflowTask) => {
            const parsedOutput = safeParseOutput(workflowTask.output);
            const summary: { taskId: string; type: string; status: string; output: unknown; error?: string } = {
                taskId: workflowTask.taskId,
                type: workflowTask.taskType,
                status: workflowTask.status,
                output: parsedOutput
            };

            if (workflowTask.status === TaskStatus.Failed) {
                const parsedError =
                    typeof parsedOutput === 'object' && parsedOutput !== null && 'error' in parsedOutput
                        ? String((parsedOutput as { error?: unknown }).error || 'Task failed')
                        : 'Task failed';
                summary.error = parsedError;
            }

            return summary;
        });

        const failedCount = taskSummaries.filter((summary) => summary.status === TaskStatus.Failed).length;
        const completedCount = taskSummaries.filter((summary) => summary.status === TaskStatus.Completed).length;

        return {
            workflowId: task.workflow.workflowId,
            tasks: taskSummaries,
            finalReport: `Aggregated ${taskSummaries.length} preceding tasks. Completed: ${completedCount}, Failed: ${failedCount}.`
        };
    }
}
