import { userAskedForTask } from './task-request';

describe('userAskedForTask', () => {
  it('is true when the user asks for a task, ticket or issue (English or Hinglish)', () => {
    expect(userAskedForTask('create a task to fix the login page', 'jira', 'Jira')).toBe(true);
    expect(userAskedForTask('login bug ka ticket bana do', 'linear', 'Linear')).toBe(true);
    expect(userAskedForTask('Add an issue for the crash', 'linear', 'Linear')).toBe(true);
  });

  it('is true when the user names the tool', () => {
    expect(userAskedForTask('jira mein daal do: invoice PDF', 'jira', 'Jira')).toBe(true);
    expect(userAskedForTask('Put this in Todoist please', 'todoist', 'Todoist')).toBe(true);
  });

  it('is false when the message does not ask for one (the model got the idea elsewhere)', () => {
    expect(userAskedForTask('what did Akash say about the budget?', 'jira', 'Jira')).toBe(false);
    expect(userAskedForTask('summarise my emails from today', 'linear', 'Linear')).toBe(false);
    // Words that only contain a keyword do not count.
    expect(userAskedForTask('multitasking is hard', 'jira', 'Jira')).toBe(false);
  });
});
