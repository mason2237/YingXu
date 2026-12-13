// YingXu modification 2026-12-12. Task sources can contain passcodes and keys.
package queue

import (
	"encoding/json"
	"os"
	"pandl/internal/account"
	"pandl/internal/fsutil"
)

func readTasks(path string, target any) error {
	if os.Getenv("YINGXU_PRIVATE_QUEUE") != "1" {
		return fsutil.ReadJSON(path, target)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	data, err := account.DefaultProtector().Unprotect(raw)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, target)
}
func writeTasks(path string, data []byte) error {
	if os.Getenv("YINGXU_PRIVATE_QUEUE") == "1" {
		encrypted, err := account.DefaultProtector().Protect(data)
		if err != nil {
			return err
		}
		data = encrypted
	}
	return fsutil.WriteFileAtomic(path, data)
}
