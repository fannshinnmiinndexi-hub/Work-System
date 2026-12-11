import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

# `mem task`: the task list beside the memory (taskman, from task-manager/), without loading the memory.
if sys.argv[1:2] == ["task"]:
    from taskman.cli import main as task_main  # noqa: E402

    sys.exit(task_main(sys.argv[2:], root=Path(__file__).resolve().parent.parent))

from memsys.cli_agent import main  # noqa: E402

main()
