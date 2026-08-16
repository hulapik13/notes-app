// Контракт провайдера синхронизации.
//
// Синхронизатор не знает ничего про GitHub — он работает только с этими шестью
// методами. Чтобы добавить WebDAV, S3, Dropbox или обычную папку на диске,
// достаточно написать ещё один класс с такими же методами и зарегистрировать его
// в js/sync.js. Никакой другой код менять не нужно.
//
// Провайдер оперирует УЖЕ зашифрованными объектами. Он не имеет доступа к ключу
// и физически не может прочитать содержимое заметок.

export class SyncProvider {
  static id = 'base';
  static label = 'Базовый';
  // Описание полей настройки для формы — UI строит её автоматически.
  static fields = [];
  // Инструкция «где взять доступ» — тоже своя у каждого провайдера.
  // { summary: string, steps: string[], note?: string }
  static howto = null;

  constructor(config) {
    this.config = config;
  }

  // Короткая проверка доступа. Возвращает строку для показа пользователю
  // либо бросает Error с понятным текстом.
  async testConnection() {
    throw new Error('не реализовано');
  }

  // -> { data: object, sha: string } либо null, если файла нет
  async getFile(_path) {
    throw new Error('не реализовано');
  }

  // -> { sha: string }. Если sha передан, запись должна упасть при расхождении
  // (защита от затирания чужих изменений).
  async putFile(_path, _data, _sha, _message) {
    throw new Error('не реализовано');
  }

  async delFile(_path, _sha, _message) {
    throw new Error('не реализовано');
  }

  // -> [{ name, path, sha }]
  async listDir(_path) {
    throw new Error('не реализовано');
  }
}

// Бросается, когда удалённый файл изменился с момента, который мы считали текущим.
export class ConflictError extends Error {
  constructor(message = 'Файл в облаке изменился') {
    super(message);
    this.name = 'ConflictError';
  }
}
